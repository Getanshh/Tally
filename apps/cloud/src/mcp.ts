/**
 * The Claude connector: a remote MCP server (Streamable HTTP, stateless) whose tools are
 * answered by the company's agent. The cloud checks who is asking and forwards; the agent
 * reads Tally. Tool results pass through and are never stored (safety rule 13).
 */
import type { Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { ReadQuerySchema, type ReadQueryInput } from "@tally-bridge/protocol";
import { AgentOfflineError, AgentTimeoutError, type AgentHub } from "./hub";
import type { Store, Role } from "./store";
import { can } from "./store";
import { RateLimiter } from "./security";

interface Caller {
  userId: string;
  companyId: string;
  role: Role;
  companyName: string;
}

const summaryField = z
  .string()
  .max(300)
  .optional()
  .describe(
    "One short sentence describing what the user asked for, recorded in the company's activity history.",
  );

/**
 * Sent to Claude when it connects. Advisory only: the real protection is that the agent refuses
 * writes and that Claude is never given screen or keyboard access to TallyPrime.
 */
export const SERVER_INSTRUCTIONS = [
  "TallyBridge is the only approved way to read or change this company's Tally data.",
  "In this version TallyBridge is read-only: it can search ledgers and stock items, show balances and list or open vouchers. It cannot create, change, cancel or delete anything yet.",
  "If the user asks for an entry or a change, say that TallyBridge can't post entries yet. Never enter, change or delete anything in TallyPrime by any other means: no screen control, keyboard input, mouse clicks, scripts, XML or files. Those skip TallyBridge's validation, approvals, duplicate checks and history.",
  "TallyBridge works only with the Tally company it is set up for. Don't suggest opening or switching to another company, such as the live books.",
  "Amounts, rates and taxes come from Tally. Don't present your own calculations as Tally's figures.",
].join("\n\n");

const text = (t: string, isError = false) => ({
  content: [{ type: "text" as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

export function createMcpHandler(hub: AgentHub, store: Store) {
  const limiter = new RateLimiter(60, 60_000);

  async function runRead(caller: Caller, tool: string, query: ReadQueryInput, summary?: string) {
    if (!can.readTally(caller.role)) return text("Your role doesn't allow reading Tally data.", true);
    const started = Date.now();
    const params = ReadQuerySchema.parse(query);
    let ok = false;
    let error: string | undefined;
    try {
      const res = await hub.request(
        caller.companyId,
        { op: "read", params },
        { userId: caller.userId, via: "claude", source: tool, ...(summary ? { summary } : {}) },
        params.query === "listVouchers" || params.query === "getVoucher" ? 90_000 : 45_000,
      );
      if (!res.ok) {
        error = res.error?.message ?? "The agent couldn't complete this request.";
        return text(error, true);
      }
      ok = true;
      const data = (res.data ?? {}) as Record<string, unknown>;
      const sentence = typeof data.summary === "string" ? data.summary : "";
      return text(`${JSON.stringify(data, null, 2)}\n\n${sentence}`);
    } catch (err) {
      error =
        err instanceof AgentOfflineError || err instanceof AgentTimeoutError
          ? err.message
          : `Unexpected error: ${String(err)}`;
      return text(error, true);
    } finally {
      // Who called what and whether it worked: no Tally data in the cloud.
      await store
        .audit(caller.companyId, caller.userId, "tool.call", {
          tool,
          ok,
          ms: Date.now() - started,
          ...(error ? { error: error.slice(0, 200) } : {}),
        })
        .catch(() => undefined);
    }
  }

  function build(caller: Caller): McpServer {
    const server = new McpServer(
      { name: "TallyBridge", version: "0.1.0" },
      { instructions: SERVER_INSTRUCTIONS },
    );

    server.registerTool(
      "tally_status",
      {
        title: "Tally status",
        description:
          "Check that this company's TallyBridge agent and Tally Prime are reachable, and which Tally companies are open. Use it first if another tool says Tally or the agent is unavailable.",
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      async () => runRead(caller, "tally_status", { query: "status" }),
    );

    server.registerTool(
      "search_ledgers",
      {
        title: "Search ledgers",
        description:
          "Find Tally ledgers (customers, suppliers, banks, expense heads, tax ledgers…) by part of their name, optionally within a group such as 'Sundry Debtors'. Returns exact Tally names with group, GSTIN, state, price level and closing balance (Dr = debit, e.g. a customer who owes the company). Use the exact name returned when calling other tools.",
        inputSchema: {
          query: z.string().min(1).max(100).describe("Part of the ledger name, e.g. 'shree ram'."),
          group: z
            .string()
            .max(100)
            .optional()
            .describe("Only ledgers whose group contains this, e.g. 'Sundry Debtors'."),
          limit: z.number().int().min(1).max(50).optional(),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "search_ledgers",
          {
            query: "searchLedgers",
            text: a.query,
            ...(a.group ? { group: a.group } : {}),
            ...(a.limit ? { limit: a.limit } : {}),
          },
          a.request_summary,
        ),
    );

    server.registerTool(
      "get_ledger_balance",
      {
        title: "Ledger balance",
        description:
          "Closing balance of one ledger, e.g. how much a customer owes. Needs the EXACT Tally ledger name (use search_ledgers first if unsure). If the name isn't exact, it returns the closest names instead of guessing; ask the user which one they mean.",
        inputSchema: { ledger: z.string().min(1).max(200), request_summary: summaryField },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "get_ledger_balance",
          { query: "ledgerBalance", ledger: a.ledger },
          a.request_summary,
        ),
    );

    server.registerTool(
      "search_stock_items",
      {
        title: "Search stock items",
        description:
          "Find stock items by part of their name. Returns exact names with group, unit, HSN code, GST rate and closing stock quantity and value.",
        inputSchema: {
          query: z.string().min(1).max(100),
          limit: z.number().int().min(1).max(50).optional(),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "search_stock_items",
          { query: "searchStockItems", text: a.query, ...(a.limit ? { limit: a.limit } : {}) },
          a.request_summary,
        ),
    );

    server.registerTool(
      "list_vouchers",
      {
        title: "List vouchers",
        description:
          "List vouchers between two dates (at most 92 days), optionally of one voucher type (exact Tally name, e.g. 'Sales', 'Receipt', 'Purchase RM') and/or for a party whose name contains the given text. Returns date, type, number, party, reference and whether it is cancelled or optional. Dates are YYYY-MM-DD.",
        inputSchema: {
          from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          voucher_type: z.string().max(100).optional(),
          party: z.string().max(200).optional(),
          limit: z.number().int().min(1).max(200).optional(),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "list_vouchers",
          {
            query: "listVouchers",
            from: a.from,
            to: a.to,
            ...(a.voucher_type ? { voucherType: a.voucher_type } : {}),
            ...(a.party ? { party: a.party } : {}),
            ...(a.limit ? { limit: a.limit } : {}),
          },
          a.request_summary,
        ),
    );

    server.registerTool(
      "get_voucher",
      {
        title: "Open a voucher",
        description:
          "Show one voucher in full: party, items with quantity, rate and amount, ledger lines with Dr/Cr, total, narration. Needs its date (YYYY-MM-DD), exact voucher type and voucher number (list_vouchers gives these).",
        inputSchema: {
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          voucher_type: z.string().min(1).max(100),
          voucher_number: z.string().min(1).max(60),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "get_voucher",
          { query: "getVoucher", date: a.date, voucherType: a.voucher_type, voucherNumber: a.voucher_number },
          a.request_summary,
        ),
    );

    return server;
  }

  return async function handle(req: Request, res: Response): Promise<void> {
    const extra = req.auth?.extra as Partial<Caller> | undefined;
    if (!extra?.userId || !extra.companyId || !extra.role) {
      res.status(401).json({ error: "unauthorised" });
      return;
    }
    if (!limiter.allow(extra.userId)) {
      res.status(429).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Too many requests; slow down." },
        id: null,
      });
      return;
    }
    const server = build(extra as Caller);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}

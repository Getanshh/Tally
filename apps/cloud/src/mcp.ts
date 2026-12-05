/**
 * The Claude connector: a remote MCP server (Streamable HTTP, stateless) whose tools are
 * answered by the company's agent. The cloud checks who is asking and forwards; the agent
 * reads Tally. Tool results pass through and are never stored (safety rule 13).
 */
import type { Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  GST_REGISTRATION_TYPES,
  REPORT_NAMES,
  ReadQuerySchema,
  type Operation,
  type ReadQueryInput,
} from "@tally-bridge/protocol";
import { AgentOfflineError, AgentTimeoutError, LicenceError, type AgentHub } from "./hub";
import type { Store, Role } from "./store";
import { can } from "./store";
import { RateLimiter, newToken } from "./security";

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
  "Reading: search ledgers and stock items, show balances, list or open vouchers.",
  "Entries: TallyBridge can create receipts, payments, contras, journals, new party ledgers; on the sales side sales invoices, credit notes (sales returns) and sales orders with items; on the purchase side purchase orders, purchase invoices against a purchase order, and debit notes (purchase returns). Always in two steps: (1) prepare_voucher, prepare_invoice, prepare_purchase or prepare_party checks the entry against Tally and returns a preview; nothing is posted. (2) Show the user the preview exactly as returned (every line, quantity, rate, amount, tax, total, date, the voucher type and any linked order or invoice) and any warnings, and ask them to confirm. Only after the user clearly says yes in their reply, call post_entry with that preview_id and preview_hash. Never call post_entry in the same turn as the prepare call, and never post a preview the user hasn't seen.",
  "Invoices: rates, discounts, GST and totals are taken from Tally (the party's price level, otherwise the item's standard rate), never from you. If the user mentions a rate, pass it as 'rate' so TallyBridge can compare it, and show any warning about a difference. Every item line needs an exact godown (list_godowns).",
  "Purchases: a purchase order takes each item's standard cost from Tally. A purchase invoice must be against a purchase order (give its number and date: list_purchase_orders / get_purchase_order show what is still pending) and needs the supplier's invoice number and date; rates come from the purchase order and quantities can't exceed what is pending. A debit note is against a purchase invoice (its voucher number and date in Tally) and takes that invoice's rates.",
  "Approvals: some entries need sign-off (level 'confirm' or 'approval' in the preview, with the reason in 'needs'). Show the preview and the reason; if the user says yes, post_entry sends it to the TallyBridge Approval Centre instead of posting (status 'pending_approval'). Tell the user plainly that nothing is in Tally yet and that it will be posted only after the approval in the TallyBridge app (Confirm: they enter their own code there). Never ask for or accept authenticator codes in the chat. Later, entry_status says whether it was approved and posted.",
  "If a prepare call returns 'invalid', show the problems and the suggested exact names; ask the user which they mean. Never guess a party, ledger, item, godown or voucher type. If it returns 'blocked', explain why; don't look for a way around it.",
  "If post_entry says the outcome is unknown, tell the user and offer to call post_entry again with the same preview: TallyBridge checks Tally first and never posts twice. If it reports FAILED_VERIFY, tell the user plainly that a person must check that entry in Tally.",
  "Changes to what is already in Tally: to correct a voucher, call prepare_voucher, prepare_invoice or prepare_purchase with 'replaces' (its exact type, number and date, and the reason) and the corrected voucher; to cancel or delete one, prepare_voucher_change; to change a party's GSTIN, registration type or state, prepare_party_gst_change. Show the preview (the voucher as it is now and what it becomes) and the reason. These always need approval in the TallyBridge app (deleting: only the Super Admin), so post_entry sends them to the Approval Centre. If Tally changed in the meantime, the approved change is refused and must be asked for again.",
  "TallyBridge can't yet create purchase invoices without a purchase order, receipt notes, items that track batches, or change stock items or a party's address. Say so if asked.",
  "Never enter, change or delete anything in TallyPrime by any other means: no screen control, keyboard input, mouse clicks, scripts, XML or files. Those skip TallyBridge's validation, approvals, duplicate checks and history.",
  "TallyBridge works only with the Tally company it is set up for. Don't suggest opening or switching to another company, such as the live books.",
  "Amounts in a preview are computed by TallyBridge from what was asked; rates and balances come from Tally. Don't present your own calculations as Tally's figures.",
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
        ["listVouchers", "getVoucher", "purchaseOrders", "purchaseOrder", "report"].includes(params.query)
          ? 90_000
          : 45_000,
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
        err instanceof AgentOfflineError || err instanceof AgentTimeoutError || err instanceof LicenceError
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

  /** prepare / post / entry status: the agent decides; the cloud checks the role and forwards. */
  async function runWrite(
    caller: Caller,
    tool: string,
    makeOp: (requestId: string) => Operation,
    summary: string | undefined,
    timeoutMs: number,
  ) {
    if (!can.writeTally(caller.role))
      return text("Your role (Viewer) can't ask for entries in Tally. Ask your Super Admin.", true);
    const started = Date.now();
    let ok = false;
    let error: string | undefined;
    try {
      const res = await hub.request(
        caller.companyId,
        makeOp(`req_${newToken(12)}`),
        { userId: caller.userId, via: "claude", source: tool, ...(summary ? { summary } : {}) },
        timeoutMs,
      );
      if (!res.ok) {
        error = `${res.error?.code ?? "ERROR"}: ${res.error?.message ?? "The agent couldn't complete this request."}`;
        return text(error, true);
      }
      ok = true;
      const data = (res.data ?? {}) as Record<string, unknown>;
      return text(
        `${JSON.stringify(data, null, 2)}\n\n${typeof data.summary === "string" ? data.summary : ""}`,
      );
    } catch (err) {
      error =
        err instanceof LicenceError
          ? `${err.message} Nothing was sent to Tally.`
          : err instanceof AgentOfflineError || err instanceof AgentTimeoutError
            ? `${err.message} If this was post_entry, the entry may or may not be in Tally: check with entry_status before trying again.`
            : `Unexpected error: ${String(err)}`;
      return text(error, true);
    } finally {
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
      "get_report",
      {
        title: "Accounts report",
        description:
          "Reports worked out from Tally's own balances and vouchers: trialBalance, profitAndLoss, balanceSheet, stockSummary (as of 'to'); outstanding (bills owed to us = receivable, or by us = payable, aged 0–30/31–60/61–90/91–180/over 180 days; optionally one party via 'ledger'); ledgerStatement (exact 'ledger', from–to, running balance); register (sales or purchase, from–to, returns deducted); gstSummary (output vs input tax by head, from–to; not a GST return). 'to' defaults to today; statements, registers and the GST summary need 'from' and take at most 92 days. Dates YYYY-MM-DD. Read-only.",
        inputSchema: {
          report: z.enum(REPORT_NAMES),
          from: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          to: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          side: z.enum(["receivable", "payable"]).optional().describe("outstanding only"),
          ledger: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe("Exact ledger (statement) or party (outstanding)."),
          register: z.enum(["sales", "purchase"]).optional().describe("register only"),
          detailed: z.boolean().optional().describe("Ledger-wise detail under each group."),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "get_report",
          {
            query: "report",
            report: a.report,
            ...(a.from ? { from: a.from } : {}),
            ...(a.to ? { to: a.to } : {}),
            ...(a.side ? { side: a.side } : {}),
            ...(a.ledger ? { ledger: a.ledger } : {}),
            ...(a.register ? { register: a.register } : {}),
            ...(a.detailed ? { detailed: true } : {}),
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

    server.registerTool(
      "list_voucher_types",
      {
        title: "Voucher types",
        description:
          "Exact names of this company's Tally voucher types and the predefined type each is based on (Receipt, Payment, Contra, Journal, Sales…). Use it to find the exact voucher_type for prepare_voucher.",
        inputSchema: { request_summary: summaryField },
        annotations: { readOnlyHint: true },
      },
      async (a) => runRead(caller, "list_voucher_types", { query: "voucherTypes" }, a.request_summary),
    );

    /** Correcting a voucher already in Tally: the prepare tools build the corrected voucher. */
    const replacesField = z
      .object({
        voucher_type: z.string().min(1).max(100),
        voucher_number: z.string().min(1).max(60),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        reason: z.string().min(3).max(300).describe("Why it is being corrected; shown to the approver."),
      })
      .optional()
      .describe(
        "Only to CORRECT a voucher that is already in Tally: its exact voucher type, number and date. The rest of this call is then the corrected voucher (same voucher type), and it needs approval in the TallyBridge app.",
      );
    type Replaces = z.infer<typeof replacesField>;
    const alterOr = (r: Replaces, proposal: Record<string, unknown>): Record<string, unknown> =>
      r
        ? {
            kind: "alterVoucher",
            voucher: { voucherType: r.voucher_type, voucherNumber: r.voucher_number, date: r.date },
            replacement: proposal,
            reason: r.reason,
          }
        : proposal;

    const amount = z
      .union([z.string().min(1).max(20), z.number().positive()])
      .describe('Rupees, e.g. 100000 or "1,00,000.50". Up to 2 decimals.');

    server.registerTool(
      "prepare_voucher",
      {
        title: "Prepare an entry (preview only)",
        description:
          "Check a receipt, payment, contra or journal against Tally and get a PREVIEW. Nothing is posted. Every ledger and the voucher type must be EXACT Tally names (use search_ledgers / list_voucher_types). Each line is a ledger with Dr or Cr and an amount; debits must equal credits. Receipt: Dr the bank/cash ledger, Cr the party. Payment: Dr the party or expense, Cr the bank/cash ledger. Contra: only cash and bank ledgers. Journal: no cash or bank ledgers. For a party line you may give a bill reference (against an invoice, a new reference, or advance); without one it goes On Account. Show the preview to the user and only call post_entry after they confirm.",
        inputSchema: {
          voucher_class: z.enum(["receipt", "payment", "contra", "journal"]),
          voucher_type: z.string().min(1).max(100).describe("Exact Tally voucher type name, e.g. 'Receipt'."),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .describe("YYYY-MM-DD"),
          entries: z
            .array(
              z.object({
                ledger: z.string().min(1).max(200),
                side: z.enum(["Dr", "Cr"]),
                amount,
                bill_ref: z
                  .object({
                    type: z.enum(["onAccount", "against", "new", "advance"]),
                    name: z.string().min(1).max(60).optional(),
                  })
                  .optional()
                  .describe("Party lines only. 'against' an existing bill (name = bill/invoice number)."),
              }),
            )
            .min(2)
            .max(30),
          narration: z.string().max(500).optional(),
          replaces: replacesField,
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runWrite(
          caller,
          "prepare_voucher",
          (requestId) =>
            ({
              op: "prepare",
              params: {
                requestId,
                requestedBy: caller.userId,
                proposal: alterOr(a.replaces, {
                  kind: "accountingVoucher",
                  voucherClass: a.voucher_class,
                  voucherType: a.voucher_type,
                  date: a.date,
                  entries: a.entries.map((e) => ({
                    ledger: e.ledger,
                    side: e.side,
                    amount: e.amount,
                    ...(e.bill_ref
                      ? {
                          billRef:
                            e.bill_ref.type === "onAccount"
                              ? { type: "onAccount" }
                              : { type: e.bill_ref.type, name: e.bill_ref.name ?? "" },
                        }
                      : {}),
                  })),
                  ...(a.narration ? { narration: a.narration } : {}),
                }),
              },
            }) as Operation,
          a.request_summary,
          90_000,
        ),
    );

    server.registerTool(
      "list_godowns",
      {
        title: "Godowns",
        description: "Exact names of this company's godowns (stock locations). Every invoice line needs one.",
        inputSchema: { request_summary: summaryField },
        annotations: { readOnlyHint: true },
      },
      async (a) => runRead(caller, "list_godowns", { query: "godowns" }, a.request_summary),
    );

    server.registerTool(
      "prepare_invoice",
      {
        title: "Prepare a sales invoice, credit note or sales order (preview only)",
        description:
          "Check a sales invoice, credit note (sales return) or sales order with items against Tally and get a PREVIEW. Nothing is posted. Party, sales ledger, items, godowns and voucher type must be EXACT Tally names (use search_ledgers, search_stock_items, list_godowns, list_voucher_types). Give only quantities: TallyBridge takes each rate from Tally (the party's price level, else the item's standard rate), works out GST (CGST+SGST within the company's state, IGST otherwise) and the total. If the user mentioned a rate, pass it as 'rate' only so it can be compared. Show the preview and any warnings, and only call post_entry after the user confirms.",
        inputSchema: {
          voucher_class: z.enum(["sales", "credit_note", "sales_order"]),
          voucher_type: z.string().min(1).max(100).describe("Exact Tally voucher type name, e.g. 'Sales'."),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .describe("YYYY-MM-DD"),
          party: z.string().min(1).max(200).describe("Exact customer ledger (or Cash for a cash sale)."),
          sales_ledger: z.string().min(1).max(200).describe("Exact sales ledger, under Sales Accounts."),
          items: z
            .array(
              z.object({
                item: z.string().min(1).max(200).describe("Exact stock item name."),
                quantity: z
                  .union([z.string().min(1).max(20), z.number().positive()])
                  .describe("In the item's unit, up to 4 decimals."),
                unit: z.string().min(1).max(30).optional().describe("Optional; must be the item's unit."),
                godown: z.string().min(1).max(100).describe("Exact godown name."),
                rate: amount
                  .optional()
                  .describe("Only if the user mentioned one: compared with Tally's rate, never used."),
              }),
            )
            .min(1)
            .max(100),
          gst_ledgers: z
            .object({
              central: z.string().min(1).max(200).optional(),
              state: z.string().min(1).max(200).optional(),
              integrated: z.string().min(1).max(200).optional(),
            })
            .optional()
            .describe("Only if TallyBridge asks: exact CGST / SGST / IGST ledgers."),
          round_off_ledger: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe("Exact round-off ledger, to round the total to the rupee."),
          bill_ref: z
            .object({
              type: z.enum(["onAccount", "against", "new", "advance"]),
              name: z.string().min(1).max(60).optional(),
            })
            .optional()
            .describe(
              "Optional. Default for a sales invoice: a new bill named after TallyBridge's reference.",
            ),
          narration: z.string().max(500).optional(),
          replaces: replacesField,
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runWrite(
          caller,
          "prepare_invoice",
          (requestId) =>
            ({
              op: "prepare",
              params: {
                requestId,
                requestedBy: caller.userId,
                proposal: alterOr(a.replaces, {
                  kind: "itemVoucher",
                  voucherClass: (
                    { sales: "sales", credit_note: "creditNote", sales_order: "salesOrder" } as const
                  )[a.voucher_class],
                  voucherType: a.voucher_type,
                  date: a.date,
                  party: a.party,
                  salesLedger: a.sales_ledger,
                  items: a.items.map((i) => ({
                    item: i.item,
                    quantity: i.quantity,
                    godown: i.godown,
                    ...(i.unit ? { unit: i.unit } : {}),
                    ...(i.rate !== undefined ? { rate: i.rate } : {}),
                  })),
                  ...(a.gst_ledgers ? { gstLedgers: a.gst_ledgers } : {}),
                  ...(a.round_off_ledger ? { roundOffLedger: a.round_off_ledger } : {}),
                  ...(a.bill_ref
                    ? {
                        billRef:
                          a.bill_ref.type === "onAccount"
                            ? { type: "onAccount" }
                            : { type: a.bill_ref.type, name: a.bill_ref.name ?? "" },
                      }
                    : {}),
                  ...(a.narration ? { narration: a.narration } : {}),
                }),
              },
            }) as Operation,
          a.request_summary,
          90_000,
        ),
    );

    server.registerTool(
      "list_purchase_orders",
      {
        title: "Purchase orders",
        description:
          "List purchase orders in a date range (at most 92 days), newest first, optionally for one supplier (part of the name). Use get_purchase_order to see what is still pending on one.",
        inputSchema: {
          from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          party: z.string().min(1).max(200).optional(),
          limit: z.number().int().min(1).max(200).optional(),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "list_purchase_orders",
          {
            query: "purchaseOrders",
            from: a.from,
            to: a.to,
            ...(a.party ? { party: a.party } : {}),
            ...(a.limit ? { limit: a.limit } : {}),
          },
          a.request_summary,
        ),
    );

    server.registerTool(
      "get_purchase_order",
      {
        title: "Open a purchase order",
        description:
          "One purchase order with, for each item, the quantity ordered, already invoiced and still pending, and its rate. Needs the PO's voucher number and date (YYYY-MM-DD).",
        inputSchema: {
          voucher_number: z.string().min(1).max(60),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runRead(
          caller,
          "get_purchase_order",
          { query: "purchaseOrder", voucherNumber: a.voucher_number, date: a.date },
          a.request_summary,
        ),
    );

    const voucherRef = z.object({
      voucher_number: z.string().min(1).max(60),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    });

    server.registerTool(
      "prepare_purchase",
      {
        title: "Prepare a purchase order, purchase invoice or debit note (preview only)",
        description:
          "Check a purchase order, purchase invoice or debit note (purchase return) with items against Tally and get a PREVIEW. Nothing is posted. Supplier, purchase ledger, items, godowns and voucher type must be EXACT Tally names. Give only quantities. Purchase order: each rate is the item's standard cost in Tally. Purchase invoice: purchase_order (number and date) and supplier_invoice (the supplier's number and date) are required; rates come from the PO and quantities can't exceed what is still pending on it. Debit note: purchase_invoice (its voucher number and date in Tally) is required; rates come from it. GST is worked out from the states. Show the preview and any warnings, and only call post_entry after the user confirms.",
        inputSchema: {
          voucher_class: z.enum(["purchase_order", "purchase", "debit_note"]),
          voucher_type: z
            .string()
            .min(1)
            .max(100)
            .describe("Exact Tally voucher type name, e.g. 'Purchase Order', 'Purchase' or 'Debit Note'."),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .describe("YYYY-MM-DD"),
          party: z.string().min(1).max(200).describe("Exact supplier ledger."),
          purchase_ledger: z
            .string()
            .min(1)
            .max(200)
            .describe("Exact purchase ledger, under Purchase Accounts."),
          items: z
            .array(
              z.object({
                item: z.string().min(1).max(200).describe("Exact stock item name."),
                quantity: z
                  .union([z.string().min(1).max(20), z.number().positive()])
                  .describe("In the item's unit, up to 4 decimals."),
                unit: z.string().min(1).max(30).optional().describe("Optional; must be the item's unit."),
                godown: z.string().min(1).max(100).describe("Exact godown name."),
                rate: amount
                  .optional()
                  .describe("Only if the user mentioned one: compared with Tally's rate, never used."),
              }),
            )
            .min(1)
            .max(100),
          purchase_order: voucherRef.optional().describe("Purchase invoice only: the PO it is against."),
          supplier_invoice: z
            .object({
              number: z.string().min(1).max(60),
              date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            })
            .optional()
            .describe("Purchase invoice only: the supplier's own invoice number and date."),
          purchase_invoice: voucherRef
            .optional()
            .describe(
              "Debit note only: the purchase invoice (voucher number and date in Tally) the goods go back against.",
            ),
          gst_ledgers: z
            .object({
              central: z.string().min(1).max(200).optional(),
              state: z.string().min(1).max(200).optional(),
              integrated: z.string().min(1).max(200).optional(),
            })
            .optional()
            .describe("Only if TallyBridge asks: exact CGST / SGST / IGST ledgers."),
          round_off_ledger: z.string().min(1).max(200).optional(),
          bill_ref: z
            .object({
              type: z.enum(["onAccount", "against", "new", "advance"]),
              name: z.string().min(1).max(60).optional(),
            })
            .optional()
            .describe(
              "Optional. Default: a purchase invoice opens a new bill named after the supplier's invoice number; a debit note goes against the purchase invoice's bill.",
            ),
          narration: z.string().max(500).optional(),
          replaces: replacesField,
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runWrite(
          caller,
          "prepare_purchase",
          (requestId) =>
            ({
              op: "prepare",
              params: {
                requestId,
                requestedBy: caller.userId,
                proposal: alterOr(a.replaces, {
                  kind: "purchaseVoucher",
                  voucherClass: (
                    {
                      purchase_order: "purchaseOrder",
                      purchase: "purchase",
                      debit_note: "debitNote",
                    } as const
                  )[a.voucher_class],
                  voucherType: a.voucher_type,
                  date: a.date,
                  party: a.party,
                  purchaseLedger: a.purchase_ledger,
                  items: a.items.map((i) => ({
                    item: i.item,
                    quantity: i.quantity,
                    godown: i.godown,
                    ...(i.unit ? { unit: i.unit } : {}),
                    ...(i.rate !== undefined ? { rate: i.rate } : {}),
                  })),
                  ...(a.purchase_order
                    ? {
                        purchaseOrder: {
                          voucherNumber: a.purchase_order.voucher_number,
                          date: a.purchase_order.date,
                        },
                      }
                    : {}),
                  ...(a.supplier_invoice ? { supplierInvoice: a.supplier_invoice } : {}),
                  ...(a.purchase_invoice
                    ? {
                        purchaseInvoice: {
                          voucherNumber: a.purchase_invoice.voucher_number,
                          date: a.purchase_invoice.date,
                        },
                      }
                    : {}),
                  ...(a.gst_ledgers ? { gstLedgers: a.gst_ledgers } : {}),
                  ...(a.round_off_ledger ? { roundOffLedger: a.round_off_ledger } : {}),
                  ...(a.bill_ref
                    ? {
                        billRef:
                          a.bill_ref.type === "onAccount"
                            ? { type: "onAccount" }
                            : { type: a.bill_ref.type, name: a.bill_ref.name ?? "" },
                      }
                    : {}),
                  ...(a.narration ? { narration: a.narration } : {}),
                }),
              },
            }) as Operation,
          a.request_summary,
          120_000,
        ),
    );

    server.registerTool(
      "prepare_party",
      {
        title: "Prepare a new party (preview only)",
        description:
          "Check a NEW customer or supplier ledger against Tally and get a PREVIEW. Nothing is created yet. Refused if a party with the same or a very similar name, or the same GSTIN, already exists (those are returned instead: use them). The group must be an exact Tally group under Sundry Debtors or Sundry Creditors. Give the GSTIN if the party has one (the state is taken from it), otherwise the state. Show the preview and only call post_entry after the user confirms.",
        inputSchema: {
          name: z.string().min(2).max(100),
          group: z.string().min(1).max(100).describe("Exact Tally group, e.g. 'Sundry Debtors'."),
          gstin: z.string().max(15).optional(),
          gst_registration_type: z.enum(GST_REGISTRATION_TYPES).optional(),
          state: z.string().max(60).optional(),
          address: z.array(z.string().min(1).max(100)).max(4).optional(),
          pincode: z.string().max(6).optional(),
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runWrite(
          caller,
          "prepare_party",
          (requestId) =>
            ({
              op: "prepare",
              params: {
                requestId,
                requestedBy: caller.userId,
                proposal: {
                  kind: "party",
                  name: a.name,
                  group: a.group,
                  ...(a.gstin ? { gstin: a.gstin } : {}),
                  ...(a.gst_registration_type ? { gstRegistrationType: a.gst_registration_type } : {}),
                  ...(a.state ? { state: a.state } : {}),
                  ...(a.address?.length ? { address: a.address } : {}),
                  ...(a.pincode ? { pincode: a.pincode } : {}),
                },
              },
            }) as Operation,
          a.request_summary,
          90_000,
        ),
    );

    const reasonField = z
      .string()
      .min(3)
      .max(300)
      .describe("Why, in the user's words; shown to the approver and kept in the history.");

    server.registerTool(
      "prepare_voucher_change",
      {
        title: "Prepare cancelling or deleting a voucher (preview only)",
        description:
          "Ask to CANCEL (it stays in Tally, marked cancelled) or DELETE a voucher that is already in Tally, by its exact voucher type, number and date. Nothing changes yet: the preview shows the voucher as it is now. If the user confirms, post_entry sends it to the TallyBridge Approval Centre; cancelling needs an Admin's approval and deleting the Super Admin's. To CORRECT a voucher instead, use prepare_voucher, prepare_invoice or prepare_purchase with 'replaces'.",
        inputSchema: {
          action: z.enum(["cancel", "delete"]),
          voucher_type: z.string().min(1).max(100).describe("Exact Tally voucher type name."),
          voucher_number: z.string().min(1).max(60),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .describe("YYYY-MM-DD, the voucher's date in Tally."),
          reason: reasonField,
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runWrite(
          caller,
          "prepare_voucher_change",
          (requestId) =>
            ({
              op: "prepare",
              params: {
                requestId,
                requestedBy: caller.userId,
                proposal: {
                  kind: a.action === "cancel" ? "cancelVoucher" : "deleteVoucher",
                  voucher: { voucherType: a.voucher_type, voucherNumber: a.voucher_number, date: a.date },
                  reason: a.reason,
                },
              },
            }) as Operation,
          a.request_summary,
          90_000,
        ),
    );

    server.registerTool(
      "prepare_party_gst_change",
      {
        title: "Prepare changing a party's GST details (preview only)",
        description:
          "Ask to change an existing customer's or supplier's GSTIN, GST registration type or state, from a date. The ledger must be the EXACT Tally name. Nothing changes yet: the preview shows the details now and after. If the user confirms, post_entry sends it to the TallyBridge Approval Centre (an Admin must approve). To remove a GSTIN, pass gstin null with registration type Unregistered or Consumer.",
        inputSchema: {
          ledger: z.string().min(1).max(200).describe("Exact party ledger name."),
          gstin: z.string().max(15).nullable().optional(),
          gst_registration_type: z.enum(GST_REGISTRATION_TYPES).optional(),
          state: z.string().max(60).optional(),
          effective_from: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional()
            .describe("YYYY-MM-DD; default today."),
          reason: reasonField,
          request_summary: summaryField,
        },
        annotations: { readOnlyHint: true },
      },
      async (a) =>
        runWrite(
          caller,
          "prepare_party_gst_change",
          (requestId) =>
            ({
              op: "prepare",
              params: {
                requestId,
                requestedBy: caller.userId,
                proposal: {
                  kind: "alterLedger",
                  ledger: a.ledger,
                  changes: {
                    ...(a.gstin !== undefined ? { gstin: a.gstin } : {}),
                    ...(a.gst_registration_type ? { gstRegistrationType: a.gst_registration_type } : {}),
                    ...(a.state ? { state: a.state } : {}),
                  },
                  ...(a.effective_from ? { effectiveFrom: a.effective_from } : {}),
                  reason: a.reason,
                },
              },
            }) as Operation,
          a.request_summary,
          90_000,
        ),
    );

    server.registerTool(
      "post_entry",
      {
        title: "Post a confirmed entry to Tally",
        description:
          "Post an entry the USER HAS SEEN AND CONFIRMED, using the preview_id and preview_hash from a prepare_* tool. TallyBridge re-checks it against Tally, posts it, reads it back and compares every line. If the preview's level was 'confirm' or 'approval', this sends it to the TallyBridge Approval Centre instead (status 'pending_approval'): nothing is posted until it is approved there. Posting the same preview again never creates a duplicate. Never call this without the user's explicit yes to that exact preview.",
        inputSchema: {
          preview_id: z.string().min(8).max(64),
          preview_hash: z.string().regex(/^[0-9a-f]{64}$/),
          request_summary: summaryField,
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (a) =>
        runWrite(
          caller,
          "post_entry",
          (requestId) => ({
            op: "post",
            params: {
              requestId,
              requestedBy: caller.userId,
              previewId: a.preview_id,
              previewHash: a.preview_hash,
            },
          }),
          a.request_summary,
          120_000,
        ),
    );

    server.registerTool(
      "entry_status",
      {
        title: "Entry status",
        description:
          "Whether an entry you prepared has been posted, e.g. after a timeout or an approval: previewed, pending (waiting in the Approval Centre), posted, rejected, failed, failed_verify (a person must check it) or unknown.",
        inputSchema: { preview_id: z.string().min(8).max(64) },
        annotations: { readOnlyHint: true },
      },
      async (a) => runRead(caller, "entry_status", { query: "entryStatus", previewId: a.preview_id }),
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

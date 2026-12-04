/**
 * Agent ⇄ cloud protocol (see docs/ARCHITECTURE.md).
 *
 * The cloud can ask the agent for a SHORT, FIXED list of operations with typed parameters.
 * There is deliberately no way to send raw Tally XML: every object schema is strict, so unknown
 * fields (e.g. an `xml` field) are rejected, and the agent builds all XML itself.
 */
import { z } from "zod";
import { REPORTS } from "@tally-bridge/tally-client";

export const PROTOCOL_VERSION = 1;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");
const companyName = z.string().min(1).max(200);
const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/* --------------------------------------------------------------- read operations */

/** Collections the agent can export (names map to requestCatalog in the agent). */
export const EXPORT_COLLECTIONS = [
  "loadedCompanies",
  "companyDetails",
  "ledgers",
  "groups",
  "stockItems",
  "stockGroups",
  "units",
  "godowns",
  "voucherTypes",
  "voucherIndex",
  "vouchers",
] as const;

const reportNames = Object.values(REPORTS) as [string, ...string[]];

export const ExportParamsSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("collection"),
    name: z.enum(EXPORT_COLLECTIONS),
    company: companyName.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    /** Letters, digits and "-" only: used inside a TDL filter by the agent. */
    marker: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,30}$/)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("report"),
    report: z.enum(reportNames),
    company: companyName,
    from: isoDate.optional(),
    to: isoDate.optional(),
  }),
]);
export type ExportParams = z.infer<typeof ExportParamsSchema>;

/* -------------------------------------------------------------- write operation */

/** One approver's confirmation: their id and the 6-digit authenticator code they typed. */
export const ApprovalSchema = z.strictObject({
  approverId: z.string().min(1).max(64),
  code: z.string().regex(/^\d{6}$/, "authenticator codes are 6 digits"),
  approvedAt: z.iso.datetime(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const PostApprovedParamsSchema = z.strictObject({
  proposalId: id,
  /** SHA-256 (hex) of the canonical proposal JSON; the agent recomputes and compares it. */
  proposalHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The proposal itself. Its detailed schema arrives with packages/core in Phase 2. */
  proposal: z.record(z.string(), z.unknown()),
  approvals: z.array(ApprovalSchema).min(1).max(3),
});
export type PostApprovedParams = z.infer<typeof PostApprovedParamsSchema>;

/* ------------------------------------------------------------------- messages */

export const OperationSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("health") }),
  z.strictObject({ op: z.literal("export"), params: ExportParamsSchema }),
  z.strictObject({ op: z.literal("postApproved"), params: PostApprovedParamsSchema }),
]);
export type Operation = z.infer<typeof OperationSchema>;
export const OPERATION_NAMES = ["health", "export", "postApproved"] as const;

/** cloud → agent */
export const RequestSchema = z.strictObject({
  type: z.literal("request"),
  id,
  sentAt: z.iso.datetime(),
  operation: OperationSchema,
});
export type Request = z.infer<typeof RequestSchema>;

export const ErrorSchema = z.strictObject({
  code: z.enum([
    "TALLY_UNREACHABLE",
    "TALLY_TIMEOUT",
    "TALLY_ERROR",
    "BAD_REQUEST",
    "NOT_ALLOWED",
    "APPROVAL_INVALID",
    "VALIDATION_FAILED",
    "LOW_MEMORY",
    "INTERNAL",
  ]),
  message: z.string(),
});

/** agent → cloud */
export const ResponseSchema = z.strictObject({
  type: z.literal("response"),
  id,
  ok: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  data: z.unknown().optional(),
  error: ErrorSchema.optional(),
});
export type Response = z.infer<typeof ResponseSchema>;

/** agent → cloud, first message after connecting */
export const HelloSchema = z.strictObject({
  type: z.literal("hello"),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  agentId: id,
  agentVersion: z.string().max(40),
  tallyReachable: z.boolean(),
  companies: z.array(z.string()).max(50),
  /** Companies this agent will post to (its own local whitelist), for display only. */
  writeAllowedCompanies: z.array(z.string()).max(20),
  writeEnabled: z.boolean(),
});
export type Hello = z.infer<typeof HelloSchema>;

/** agent → cloud, unsolicited */
export const EventSchema = z.strictObject({
  type: z.literal("event"),
  event: z.enum(["tallyOnline", "tallyOffline", "postStarted", "postFinished", "lowMemory"]),
  at: z.iso.datetime(),
  detail: z.string().max(500).optional(),
});
export type Event = z.infer<typeof EventSchema>;

export const PingSchema = z.strictObject({ type: z.literal("ping"), at: z.iso.datetime() });

export const AgentToCloudSchema = z.discriminatedUnion("type", [
  HelloSchema,
  ResponseSchema,
  EventSchema,
  PingSchema,
]);
export const CloudToAgentSchema = z.discriminatedUnion("type", [RequestSchema, PingSchema]);
export type AgentToCloud = z.infer<typeof AgentToCloudSchema>;
export type CloudToAgent = z.infer<typeof CloudToAgentSchema>;

/** Parse an incoming frame on the agent side. Never throws; invalid frames are reported. */
export function parseCloudToAgent(
  raw: string,
): { ok: true; message: CloudToAgent } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const r = CloudToAgentSchema.safeParse(json);
  return r.success ? { ok: true, message: r.data } : { ok: false, error: z.prettifyError(r.error) };
}

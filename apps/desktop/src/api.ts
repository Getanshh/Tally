/** Talks to the TallyBridge cloud API. Session token kept in localStorage during development. */
declare const __CLOUD_URL__: string;
export const CLOUD_URL: string = __CLOUD_URL__;

const KEY = "tallybridge.session";
export const session = {
  get: (): string | null => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set: (t: string | null): void => {
    try {
      if (t) localStorage.setItem(KEY, t);
      else localStorage.removeItem(KEY);
    } catch {
      /* private mode: session lasts until reload */
    }
  },
};

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = session.get();
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok)
    throw new ApiError(
      typeof body.error === "string" ? body.error : `Request failed (${res.status})`,
      res.status,
      body,
    );
  return body as T;
}

export type Role = "super_admin" | "admin" | "user" | "viewer";
export const roleName: Record<Role, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  user: "User",
  viewer: "Viewer",
};
export interface User {
  id: string;
  email: string;
  name: string;
}
export interface Membership {
  companyId: string;
  companyName: string;
  role: Role;
}
export interface AgentLive {
  agentId: string;
  version: string;
  tallyReachable: boolean;
  companies: string[];
  /** The agent's end-to-end encryption key (checked again by the agent when pairing). */
  publicKey: string;
  policyVersion: number;
  pairingOpen: boolean;
  connectedAt: string;
  lastSeenAt: string;
}
export interface Overview {
  company: { id: string; name: string; created_at: string } | null;
  licence: { plan: string; status: string; seats: number; expires_at: string } | null;
  members: number;
  today: { requests: number; failed: number; activeUsers: number };
  role: Role;
  agent: { online: boolean; agents: AgentLive[] };
}
export interface HistoryEntry {
  seq: number;
  at: string;
  userId: string | null;
  userName: string | null;
  via: "claude" | "app" | "system";
  source: string | null;
  summary: string | null;
  op: string;
  status: "ok" | "error" | "refused";
  durationMs: number;
  error: string | null;
}
export interface Member {
  userId: string;
  email: string;
  name: string;
  role: Role;
  status: string;
  createdAt: string;
}
export interface AgentRow {
  id: string;
  name: string;
  version: string | null;
  revoked: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  online: AgentLive | null;
}
export interface AuditEvent {
  id: string;
  at: string;
  userId: string | null;
  userName: string | null;
  kind: string;
  detail: Record<string, unknown>;
}

export const canManage = (r: Role): boolean => r === "super_admin";
export const canSeeAll = (r: Role): boolean => r === "super_admin" || r === "admin";

export function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

const opNames: Record<string, string> = {
  "read:status": "Checked Tally status",
  "read:searchLedgers": "Searched ledgers",
  "read:ledgerBalance": "Ledger balance",
  "read:searchStockItems": "Searched stock items",
  "read:listVouchers": "Listed vouchers",
  "read:getVoucher": "Opened a voucher",
  health: "Health check",
  prepare: "Prepared an entry",
  post: "Posted an entry",
  pair: "Paired a device",
  "local:pairingCode": "Pairing code made on the Tally computer",
  "local:resetAuthenticator": "Authenticator reset on the Tally computer",
  "secure:whoami": "App connected",
  "secure:authenticator.begin": "Started authenticator setup",
  "secure:authenticator.confirm": "Set up authenticator",
  "secure:authenticator.recover": "Cleared authenticator with a backup code",
  "secure:authenticator.reset": "Reset someone's authenticator",
  "secure:policy.get": "Viewed permissions",
  "secure:policy.apply": "Changed permissions",
  "secure:devices.list": "Listed devices",
  "secure:devices.invite": "Made a pairing code for someone",
  "secure:devices.revoke": "Removed a device",
  "secure:approvals.decide": "Approved a request",
  "secure:approvals.reject": "Rejected or withdrew a request",
  "read:purchaseOrders": "Listed purchase orders",
  "read:purchaseOrder": "Opened a purchase order",
  "read:entryStatus": "Checked an entry",
};
export const opName = (op: string): string => opNames[op] ?? op;

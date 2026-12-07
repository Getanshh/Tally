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

export { ApiError, canSeeAll, roleName } from "@tally-bridge/app-client";
export type { AgentLive, Member, Membership, Overview, Role, User } from "@tally-bridge/app-client";
import { createApi, type AgentLive, type Role } from "@tally-bridge/app-client";

/** Through the dev proxy (and the Electron shell later): same origin, "/api". */
export const api = createApi("/api", session.get);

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

export function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export { opName } from "@tally-bridge/app-client";

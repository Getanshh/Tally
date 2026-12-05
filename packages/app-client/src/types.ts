/** Shapes the cloud and the agent return to the apps. */
export type Role = "super_admin" | "admin" | "user" | "viewer";
export const roleName: Record<Role, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  user: "User",
  viewer: "Viewer",
};
export const canSeeAll = (r: Role): boolean => r === "super_admin" || r === "admin";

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
export type LicenceState = "active" | "grace" | "expired" | "suspended";
export interface Overview {
  company: { id: string; name: string; created_at: string } | null;
  licence: {
    plan: string;
    status: string;
    seats: number;
    expires_at: string;
    /** active → grace (a week after expiry, still works) → expired (requests stop); or suspended. */
    state: LicenceState;
    daysLeft: number;
    graceDays: number;
  } | null;
  members: number;
  today: { requests: number; failed: number; activeUsers: number };
  role: Role;
  agent: { online: boolean; agents: AgentLive[] };
}
export interface Member {
  userId: string;
  email: string;
  name: string;
  role: Role;
  status: string;
  createdAt: string;
}

/** One request in the agent's Approval Centre (sealed `approvals.list`). */
export interface ApprovalRequest {
  previewId: string;
  requestHash: string;
  requestedBy: string;
  requestedAt: string;
  reason: string;
  canDecide: boolean;
  entryStatus: string;
  result: Record<string, unknown> | null;
  preview: Record<string, unknown>;
  sentence: string;
  level: "confirm" | "approval";
  state: "pending" | "approved" | "rejected" | "expired";
  needed: number;
  approved: number;
  superAdminOnly: boolean;
  expiresAt: string;
  decisions: { userId: string; at: string; decision: "approve" | "reject"; reason?: string }[];
}

/** One entry of the agent's own history (sealed `history.list`): everything, Tally data included. */
export interface FullHistoryEntry {
  seq: number;
  at: string;
  userId: string | null;
  via: "claude" | "app" | "system";
  source: string | null;
  summary: string | null;
  op: string;
  detail: Record<string, unknown>;
  status: "ok" | "error" | "refused";
  durationMs: number;
  error: string | null;
  hash: string;
}

export type AgentRole = "superAdmin" | "admin" | "user";
export const agentRoleName: Record<AgentRole, string> = {
  superAdmin: "Super Admin",
  admin: "Admin",
  user: "User",
};
export interface WhoAmI {
  userId: string;
  deviceId: string;
  deviceName: string;
  role: AgentRole;
  authenticator: { enrolled: boolean; enrolledAt: string | null; backupCodesLeft: number };
  policyVersion: number;
  agentFingerprint: string;
}

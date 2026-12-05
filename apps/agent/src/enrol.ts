import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hostname } from "node:os";
import { z } from "zod";

export const AgentIdentitySchema = z.object({
  agentId: z.string(),
  companyId: z.string(),
  companyName: z.string(),
  token: z.string().min(32),
  cloudUrl: z.string().url(),
});
export type AgentIdentity = z.infer<typeof AgentIdentitySchema>;

/** Exchange a one-time enrolment code (from the desktop app) for this agent's long-lived token. */
export async function enrol(cloudUrl: string, code: string, version: string): Promise<AgentIdentity> {
  const res = await fetch(`${cloudUrl.replace(/\/$/, "")}/api/agent/enrol`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: code.trim(), name: hostname(), version }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok)
    throw new Error(typeof body.error === "string" ? body.error : `Enrolment failed (HTTP ${res.status}).`);
  return AgentIdentitySchema.parse({ ...body, cloudUrl });
}

export function saveIdentity(path: string, id: AgentIdentity): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(id, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows: ACLs apply instead */
  }
}

export function loadIdentity(path: string): AgentIdentity | null {
  if (!existsSync(path)) return null;
  return AgentIdentitySchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

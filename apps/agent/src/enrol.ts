import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { z } from "zod";
import { readSealedJson, Sealer, writeSealedJson } from "./protect";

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

/** The identity (with the agent's cloud token) is sealed under the data key (protect.ts). */
export function saveIdentity(path: string, id: AgentIdentity, sealer: Sealer = Sealer.none()): void {
  writeSealedJson(path, id, sealer);
}

/** Loads the identity; one saved in the clear by an older agent is sealed again straight away. */
export function loadIdentity(path: string, sealer: Sealer = Sealer.none()): AgentIdentity | null {
  if (!existsSync(path)) return null;
  const { value, wasPlain } = readSealedJson(path, sealer);
  const id = AgentIdentitySchema.parse(value);
  if (wasPlain && sealer.kind !== "none") saveIdentity(path, id, sealer);
  return id;
}

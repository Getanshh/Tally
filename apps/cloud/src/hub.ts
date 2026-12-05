/**
 * Relay between the cloud and each company's agent. The agent connects OUT to /agent; the
 * cloud never connects in (safety rule 1). Requests are only ever routed to an agent of the
 * same company (safety rule 11). The cloud only forwards: no Tally data is stored here.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import {
  AgentToCloudSchema,
  type Actor,
  type CloudToAgent,
  type Operation,
  type Response as AgentResponse,
} from "@tally-bridge/protocol";
import type { Store } from "./store";
import { newToken } from "./security";

export const CLOSE_UNAUTHORISED = 4401;

export interface AgentInfo {
  agentId: string;
  companyId: string;
  version: string;
  tallyReachable: boolean;
  companies: string[];
  /** The agent's end-to-end encryption key; apps check it when pairing (they can't trust us blindly). */
  publicKey: string;
  policyVersion: number;
  /** No app paired yet: the code to pair the first one is shown on the Tally computer. */
  pairingOpen: boolean;
  connectedAt: string;
  lastSeenAt: string;
}

export class AgentOfflineError extends Error {
  constructor() {
    super(
      "The TallyBridge agent on your Tally computer isn't connected. Check that the computer is on and the agent is running.",
    );
  }
}
export class AgentTimeoutError extends Error {
  constructor(seconds: number) {
    super(`The agent didn't answer within ${seconds} s. Tally may be busy; try again shortly.`);
  }
}

/** The company's licence doesn't allow requests to its agent now (expired or suspended). */
export class LicenceError extends Error {}

interface Live {
  ws: WebSocket;
  info: AgentInfo;
}

export class AgentHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  /** companyId → agentId → live connection */
  private readonly live = new Map<string, Map<string, Live>>();
  private readonly pending = new Map<
    string,
    { resolve: (r: AgentResponse) => void; timer: NodeJS.Timeout }
  >();

  constructor(
    private readonly store: Store,
    private readonly log: (m: string) => void = (m) => console.log(`[hub] ${m}`),
    /** Approval events (who to notify, never Tally data), for push notifications. */
    private readonly onApprovalEvent: (
      companyId: string,
      event: "approvalPending" | "approvalDecided",
      userIds: string[],
    ) => void = () => undefined,
  ) {}

  attach(server: Server): void {
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (!req.url?.startsWith("/agent")) return;
      // The agent's token is checked before the WebSocket is accepted: nobody else gets a socket
      // to send (large) frames on.
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      const refuse = () => {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      };
      if (!token) return refuse();
      this.store
        .agentForToken(token)
        .then((agent) => {
          if (!agent) return refuse();
          this.wss.handleUpgrade(req, socket, head, (ws) => void this.onConnection(ws, agent));
        })
        .catch(() => socket.destroy());
    });
  }

  private async onConnection(
    ws: WebSocket,
    agent: NonNullable<Awaited<ReturnType<Store["agentForToken"]>>>,
  ): Promise<void> {
    let live: Live | null = null;
    const helloTimer = setTimeout(() => ws.close(4400, "no hello"), 10_000);

    ws.on("message", (raw) => {
      let json: unknown;
      try {
        json = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const parsed = AgentToCloudSchema.safeParse(json);
      if (!parsed.success) return;
      const m = parsed.data;
      if (m.type === "hello") {
        if (m.agentId !== agent.id || m.businessId !== agent.companyId) {
          ws.close(CLOSE_UNAUTHORISED, "agent identity mismatch");
          return;
        }
        clearTimeout(helloTimer);
        const now = new Date().toISOString();
        live = {
          ws,
          info: {
            agentId: agent.id,
            companyId: agent.companyId,
            version: m.agentVersion,
            tallyReachable: m.tallyReachable,
            companies: m.companies,
            publicKey: m.agentPublicKey,
            policyVersion: m.policyVersion,
            pairingOpen: m.pairingOpen,
            connectedAt: now,
            lastSeenAt: now,
          },
        };
        const byAgent = this.live.get(agent.companyId) ?? new Map<string, Live>();
        byAgent.get(agent.id)?.ws.close(4409, "replaced by a newer connection");
        byAgent.set(agent.id, live);
        this.live.set(agent.companyId, byAgent);
        this.send(ws, { type: "welcome", companyName: agent.companyName, serverTime: now });
        void this.store.touchAgent(agent.companyId, agent.id, m.agentVersion).catch(() => undefined);
        this.log(`agent ${agent.id} online for ${agent.companyId}`);
        return;
      }
      if (!live) return;
      live.info.lastSeenAt = new Date().toISOString();
      if (m.type === "ping") {
        this.send(ws, { type: "ping", at: new Date().toISOString() });
      } else if (m.type === "response") {
        const p = this.pending.get(m.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(m.id);
          p.resolve(m);
        }
      } else if (m.type === "event" && m.event === "tallyOffline") {
        live.info.tallyReachable = false;
      } else if (m.type === "event" && m.event === "tallyOnline") {
        live.info.tallyReachable = true;
      } else if (m.type === "event" && m.event === "policyApplied") {
        const v = Number(/version (\d+)/.exec(m.detail ?? "")?.[1]);
        if (Number.isInteger(v) && v > 0) live.info.policyVersion = v;
      } else if (m.type === "event" && m.event === "devicePaired") {
        live.info.pairingOpen = false;
      } else if (m.type === "event" && (m.event === "approvalPending" || m.event === "approvalDecided")) {
        const userIds = (m.detail ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter((s) => /^[A-Za-z0-9_-]{4,64}$/.test(s))
          .slice(0, 50);
        // Routed only within this agent's own company (rule 11).
        if (userIds.length) this.onApprovalEvent(agent.companyId, m.event, userIds);
      }
    });

    ws.on("close", () => {
      clearTimeout(helloTimer);
      const byAgent = this.live.get(agent.companyId);
      if (live && byAgent?.get(agent.id) === live) {
        byAgent.delete(agent.id);
        void this.store.touchAgent(agent.companyId, agent.id).catch(() => undefined);
        this.log(`agent ${agent.id} offline`);
      }
    });
  }

  private send(ws: WebSocket, m: CloudToAgent): void {
    ws.send(JSON.stringify(m));
  }

  status(companyId: string): { online: boolean; agents: AgentInfo[] } {
    const agents = [...(this.live.get(companyId)?.values() ?? [])].map((l) => ({ ...l.info }));
    return { online: agents.length > 0, agents };
  }

  /** Disconnect every agent of a company (deleted company). */
  disconnectCompany(companyId: string): void {
    for (const l of this.live.get(companyId)?.values() ?? []) l.ws.close(CLOSE_UNAUTHORISED, "revoked");
  }

  /** Disconnect an agent at once (after revoking it). */
  disconnect(companyId: string, agentId: string): void {
    this.live.get(companyId)?.get(agentId)?.ws.close(CLOSE_UNAUTHORISED, "revoked");
  }

  /** Counts for monitoring (no company names, no Tally data). */
  readonly counts = { ok: 0, refused: 0, offline: 0, timeout: 0, licence: 0 };

  stats(): { companiesOnline: number; agentsOnline: number; pending: number } {
    let agentsOnline = 0;
    for (const m of this.live.values()) agentsOnline += m.size;
    return {
      companiesOnline: [...this.live.values()].filter((m) => m.size).length,
      agentsOnline,
      pending: this.pending.size,
    };
  }

  /** Send an operation to this company's agent and wait for its answer. */
  async request(
    companyId: string,
    operation: Operation,
    actor: Actor,
    timeoutMs = 45_000,
  ): Promise<AgentResponse> {
    // Every path to the agent passes here: the licence is checked once, for all of them.
    const blocked = await this.store.licenceBlock(companyId);
    if (blocked) {
      this.counts.licence++;
      throw new LicenceError(blocked);
    }
    const target = [...(this.live.get(companyId)?.values() ?? [])][0];
    if (!target) {
      this.counts.offline++;
      throw new AgentOfflineError();
    }
    const id = `req_${newToken(12)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.counts.timeout++;
        reject(new AgentTimeoutError(Math.round(timeoutMs / 1000)));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => {
          if (r.ok) this.counts.ok++;
          else this.counts.refused++;
          resolve(r);
        },
        timer,
      });
      this.send(target.ws, { type: "request", id, sentAt: new Date().toISOString(), actor, operation });
    });
  }

  close(): void {
    for (const byAgent of this.live.values())
      for (const l of byAgent.values()) l.ws.close(1001, "server stopping");
    this.wss.close();
  }
}

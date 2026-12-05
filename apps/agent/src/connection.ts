/**
 * The agent's outbound connection to the cloud (safety rule 1: no inbound port). Reconnects
 * with backoff; a rejected token stops it for good.
 */
import WebSocket from "ws";
import { PROTOCOL_VERSION, parseCloudToAgent, type AgentToCloud } from "@tally-bridge/protocol";
import type { RequestHandler } from "./handler";
import type { TallyService } from "./tally-service";

export interface ConnectionOptions {
  cloudUrl: string;
  token: string;
  agentId: string;
  companyId: string;
  version: string;
  /** Sent in the hello: policy version, the agent's public key, whether pairing is open. */
  status: () => { policyVersion: number; agentPublicKey: string; pairingOpen: boolean };
  log?: (msg: string) => void;
}

export type ConnectionState = "connecting" | "online" | "offline" | "rejected" | "stopped";

/** Close code the cloud uses for an invalid or revoked agent token. */
export const CLOSE_UNAUTHORISED = 4401;

export class AgentConnection {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private heartbeat: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private lastSeen = 0;
  state: ConnectionState = "offline";
  private readonly log: (msg: string) => void;
  private onlineWaiters: (() => void)[] = [];

  constructor(
    private readonly opts: ConnectionOptions,
    private readonly handler: RequestHandler,
    private readonly tally: TallyService,
  ) {
    this.log = opts.log ?? ((m) => console.log(`[agent] ${m}`));
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  /** Resolves once the cloud has accepted this agent. */
  waitOnline(): Promise<void> {
    return this.state === "online" ? Promise.resolve() : new Promise((r) => this.onlineWaiters.push(r));
  }

  stop(): void {
    this.stopped = true;
    this.state = "stopped";
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.ws?.close(1000, "agent stopping");
  }

  /** Tell the cloud something happened (no Tally data, no secrets). */
  event(event: Extract<AgentToCloud, { type: "event" }>["event"], detail?: string): void {
    this.send({ type: "event", event, at: new Date().toISOString(), ...(detail ? { detail } : {}) });
  }

  private send(msg: AgentToCloud): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private connect(): void {
    if (this.stopped) return;
    this.state = "connecting";
    const url = `${this.opts.cloudUrl.replace(/^http/, "ws").replace(/\/$/, "")}/agent`;
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${this.opts.token}` } });
    this.ws = ws;
    // The cloud checks the token before accepting the WebSocket: a refused token is an HTTP 401.
    // (With this listener, ws emits no "close": we decide here.)
    ws.on("unexpected-response", (req, res) => {
      req.destroy();
      if (res.statusCode === 401) this.rejected();
      else this.retry(`the cloud answered HTTP ${res.statusCode}`);
    });

    ws.on("open", async () => {
      this.attempt = 0;
      this.lastSeen = Date.now();
      let reachable = false;
      let companies: string[] = [];
      try {
        const h = await this.tally.health();
        reachable = h.reachable;
        companies = h.companies.map((c) => c.name).slice(0, 50);
      } catch {
        /* Tally down: still connect, report unreachable */
      }
      this.send({
        type: "hello",
        protocolVersion: PROTOCOL_VERSION,
        agentId: this.opts.agentId,
        businessId: this.opts.companyId,
        agentVersion: this.opts.version,
        ...this.opts.status(),
        tallyReachable: reachable,
        companies,
      });
      this.heartbeat = setInterval(() => {
        if (Date.now() - this.lastSeen > 60_000) {
          this.log("No message from the cloud for 60 s; reconnecting.");
          ws.terminate();
          return;
        }
        this.send({ type: "ping", at: new Date().toISOString() });
      }, 20_000);
    });

    ws.on("message", async (raw) => {
      this.lastSeen = Date.now();
      const parsed = parseCloudToAgent(raw.toString());
      if (!parsed.ok) {
        this.log(`Ignored an invalid message from the cloud: ${parsed.error}`);
        return;
      }
      const m = parsed.message;
      if (m.type === "ping") return;
      if (m.type === "welcome") {
        this.state = "online";
        this.log(`Connected to the TallyBridge cloud for "${m.companyName}".`);
        this.onlineWaiters.splice(0).forEach((r) => r());
        return;
      }
      this.send(await this.handler.handle(m));
    });

    ws.on("close", (code) => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      if (code === CLOSE_UNAUTHORISED) return this.rejected();
      this.retry(`code ${code}`);
    });

    ws.on("error", (err) => this.log(`Connection error: ${err.message}`));
  }

  private rejected(): void {
    this.state = "rejected";
    this.log("The cloud rejected this agent's token (revoked or invalid). Enrol the agent again.");
  }

  private retry(why: string): void {
    if (this.stopped) return;
    this.state = "offline";
    const delay = Math.min(60_000, 1000 * 2 ** this.attempt++);
    this.log(`Disconnected (${why}); retrying in ${Math.round(delay / 1000)} s.`);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }
}

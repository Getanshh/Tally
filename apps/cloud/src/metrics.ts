/**
 * Monitoring: /metrics in the Prometheus text format, behind its own token (METRICS_TOKEN_SHA256;
 * off when unset). Only counts and gauges: no company names, no people, no Tally data (D26).
 */
import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { AgentHub } from "./hub";
import { sha256 } from "./security";

export class Metrics {
  private readonly http = new Map<string, number>();
  private readonly started = Date.now();

  constructor(
    private readonly hub: AgentHub,
    private readonly push: { sent: number; failed: number },
  ) {}

  /** Count every HTTP response by route group and status class. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      res.on("finish", () => {
        const group =
          /^\/(api|mcp|operator|oauth|token|register|authorize|agent|health|metrics)/.exec(
            req.originalUrl,
          )?.[1] ?? "other";
        const key = `${group}|${Math.floor(res.statusCode / 100)}xx`;
        this.http.set(key, (this.http.get(key) ?? 0) + 1);
      });
      next();
    };
  }

  render(): string {
    const lines: string[] = [];
    const metric = (name: string, type: "counter" | "gauge", help: string, rows: [string, number][]) => {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
      for (const [labels, v] of rows) lines.push(`${name}${labels} ${v}`);
    };
    const s = this.hub.stats();
    metric("tallybridge_up", "gauge", "The cloud is running.", [["", 1]]);
    metric("tallybridge_uptime_seconds", "gauge", "Seconds since start.", [
      ["", Math.round((Date.now() - this.started) / 1000)],
    ]);
    metric("tallybridge_agents_online", "gauge", "Agents connected now.", [["", s.agentsOnline]]);
    metric("tallybridge_companies_online", "gauge", "Companies with an agent connected now.", [
      ["", s.companiesOnline],
    ]);
    metric("tallybridge_relay_pending", "gauge", "Requests waiting for an agent's answer.", [
      ["", s.pending],
    ]);
    metric(
      "tallybridge_relay_total",
      "counter",
      "Requests relayed to agents, by outcome.",
      Object.entries(this.hub.counts).map(([k, v]) => [`{outcome="${k}"}`, v]),
    );
    metric("tallybridge_push_total", "counter", "Push notifications, by result.", [
      ['{result="sent"}', this.push.sent],
      ['{result="failed"}', this.push.failed],
    ]);
    metric(
      "tallybridge_http_responses_total",
      "counter",
      "HTTP responses by route group and status class.",
      [...this.http].map(([k, v]) => {
        const [group, cls] = k.split("|");
        return [`{group="${group}",class="${cls}"}`, v];
      }),
    );
    const mem = process.memoryUsage();
    metric("tallybridge_memory_bytes", "gauge", "Process memory.", [
      ['{kind="rss"}', mem.rss],
      ['{kind="heap_used"}', mem.heapUsed],
    ]);
    return `${lines.join("\n")}\n`;
  }

  handler(tokenSha256: string | null) {
    return (req: Request, res: Response) => {
      const token = /^Bearer (.{32,200})$/.exec(req.headers.authorization ?? "")?.[1];
      if (!tokenSha256) {
        res.status(404).json({ error: "Not found." });
        return;
      }
      const got = token ? sha256(token) : "";
      if (got.length !== tokenSha256.length || !timingSafeEqual(Buffer.from(got), Buffer.from(tokenSha256))) {
        res.status(401).json({ error: "Metrics token required." });
        return;
      }
      res.type("text/plain; version=0.0.4").send(this.render());
    };
  }
}

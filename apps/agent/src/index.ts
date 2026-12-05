import { dirname, join } from "node:path";
import type { TallyConnectionConfig } from "@tally-bridge/tally-client";
import type { FetchLike } from "@tally-bridge/tally-client/transport";
import { DEFAULT_WRITE_POLICY, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import { History } from "./history";
import { RequestHandler } from "./handler";
import { TallyService } from "./tally-service";
import { AgentConnection } from "./connection";
import { EntryStore } from "./entries";
import { Writer } from "./writer";

export const AGENT_VERSION = "0.2.0";

export interface AgentOptions {
  cloudUrl: string;
  token: string;
  agentId: string;
  companyId: string;
  /** SQLite file for the history, or ":memory:". */
  historyPath: string;
  /** SQLite file for previews and their posting state, or ":memory:". Defaults next to the history. */
  entriesPath?: string;
  /** The agent's own write policy (safety rules 1 and 5). Default: writes off. */
  writePolicy?: WritePolicy;
  tally: TallyConnectionConfig;
  defaultCompany?: string;
  educational?: boolean;
  fetchImpl?: FetchLike;
  log?: (msg: string) => void;
}

export interface RunningAgent {
  connection: AgentConnection;
  history: History;
  tally: TallyService;
  writer: Writer;
  stop(): void;
}

export async function startAgent(o: AgentOptions): Promise<RunningAgent> {
  const history = await History.open(o.historyPath);
  const tally = new TallyService({
    tally: o.tally,
    educational: o.educational ?? false,
    ...(o.defaultCompany ? { defaultCompany: o.defaultCompany } : {}),
    ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
  });
  const entries = await EntryStore.open(
    o.entriesPath ??
      (o.historyPath === ":memory:" ? ":memory:" : join(dirname(o.historyPath), "entries.sqlite")),
  );
  const writer = new Writer(
    tally,
    entries,
    o.writePolicy ?? DEFAULT_WRITE_POLICY,
    new Poster(tally.transport),
  );
  const handler = new RequestHandler(tally, history, writer);
  const connection = new AgentConnection(
    {
      cloudUrl: o.cloudUrl,
      token: o.token,
      agentId: o.agentId,
      companyId: o.companyId,
      version: AGENT_VERSION,
      ...(o.log ? { log: o.log } : {}),
    },
    handler,
    tally,
  );
  connection.start();
  return {
    connection,
    history,
    tally,
    writer,
    stop() {
      connection.stop();
      history.close();
      entries.close();
    },
  };
}

export { History } from "./history";
export { TallyService } from "./tally-service";
export { RequestHandler } from "./handler";
export { Writer, newReference, entryHash } from "./writer";
export { EntryStore } from "./entries";
export { writePolicyFromEnv } from "./config";
export { enrol, loadIdentity, saveIdentity } from "./enrol";
export { formatRupees, balanceText } from "./format";

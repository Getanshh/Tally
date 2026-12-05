import type { TallyConnectionConfig } from "@tally-bridge/tally-client";
import type { FetchLike } from "@tally-bridge/tally-client/transport";
import { History } from "./history";
import { RequestHandler } from "./handler";
import { TallyService } from "./tally-service";
import { AgentConnection } from "./connection";

export const AGENT_VERSION = "0.1.0";

export interface AgentOptions {
  cloudUrl: string;
  token: string;
  agentId: string;
  companyId: string;
  /** SQLite file for the history, or ":memory:". */
  historyPath: string;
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
  const handler = new RequestHandler(tally, history);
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
    stop() {
      connection.stop();
      history.close();
    },
  };
}

export { History } from "./history";
export { TallyService } from "./tally-service";
export { RequestHandler } from "./handler";
export { enrol, loadIdentity, saveIdentity } from "./enrol";
export { formatRupees, balanceText } from "./format";

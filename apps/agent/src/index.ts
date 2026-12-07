import { dirname, join } from "node:path";
import type { TallyConnectionConfig } from "@tally-bridge/tally-client";
import type { FetchLike } from "@tally-bridge/tally-client/transport";
import { DEFAULT_WRITE_POLICY, seedPolicy, type WritePolicy } from "@tally-bridge/core";
import { Poster } from "@tally-bridge/poster";
import { History } from "./history";
import { RequestHandler } from "./handler";
import { TallyService } from "./tally-service";
import { AgentConnection } from "./connection";
import { EntryStore } from "./entries";
import { Writer } from "./writer";
import { loadAgentKeys, type AgentKeys } from "./keys";
import { SecurityStore } from "./security";
import { Sealer } from "./protect";
import { SecureChannel } from "./secure";

export const AGENT_VERSION = "0.3.0";

export interface AgentOptions {
  cloudUrl: string;
  token: string;
  agentId: string;
  companyId: string;
  /** SQLite file for the history, or ":memory:". */
  historyPath: string;
  /** SQLite file for previews and their posting state, or ":memory:". Defaults next to the history. */
  entriesPath?: string;
  /**
   * The agent's local write settings (safety rules 1 and 5). Default: writes off. The write switch,
   * companies and TEST guard always apply; the rest seeds the first permission policy.
   */
  writePolicy?: WritePolicy;
  /** SQLite file for devices, authenticators and the policy, or ":memory:". Defaults next to the history. */
  securityPath?: string;
  /** The agent's key pair file, or null to keep it in memory. Defaults next to the history. */
  keyPath?: string | null;
  /** Seals secrets at rest (protect.ts). Default: a data key next to the history (DPAPI on Windows). */
  sealer?: Sealer;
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
  security: SecurityStore;
  channel: SecureChannel;
  keys: AgentKeys;
  /** Set when no app is paired yet: the code to type into the first app (shown on the Tally computer). */
  firstPairingCode: string | null;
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
  const inMemory = o.historyPath === ":memory:";
  const sealer =
    o.sealer ?? (inMemory ? Sealer.none() : Sealer.load(join(dirname(o.historyPath), "data-key.json")));
  const security = await SecurityStore.open(
    o.securityPath ?? (inMemory ? ":memory:" : join(dirname(o.historyPath), "security.sqlite")),
    Date.now,
    sealer,
  );
  const keys = await loadAgentKeys(
    o.keyPath !== undefined ? o.keyPath : inMemory ? null : join(dirname(o.historyPath), "agent-key.json"),
    sealer,
  );
  const local = o.writePolicy ?? DEFAULT_WRITE_POLICY;
  security.seedPolicy(seedPolicy(local));
  const currentPolicy = () => {
    const p = security.policy();
    if (!p) throw new Error("The agent's permission policy is missing.");
    return p;
  };
  // eslint-disable-next-line prefer-const -- the channel reports events through the connection made after it
  let connection: AgentConnection;
  const writer = new Writer(
    tally,
    entries,
    local,
    new Poster(tally.transport),
    currentPolicy,
    (event, userIds) => connection.event(event, userIds.join(",")),
  );
  const channel = new SecureChannel(security, keys, local, Date.now, {
    policyApplied: (v) => connection.event("policyApplied", `version ${v}`),
    devicePaired: () => connection.event("devicePaired"),
    deviceRevoked: () => connection.event("deviceRevoked"),
  });
  channel.attach({ desk: writer, history, bulk: writer });
  const handler = new RequestHandler(tally, history, writer, channel);
  connection = new AgentConnection(
    {
      cloudUrl: o.cloudUrl,
      token: o.token,
      agentId: o.agentId,
      companyId: o.companyId,
      version: AGENT_VERSION,
      status: () => ({
        policyVersion: currentPolicy().version,
        agentPublicKey: keys.publicKeyB64,
        pairingOpen: channel.pairingOpen,
      }),
      ...(o.log ? { log: o.log } : {}),
    },
    handler,
    tally,
  );
  // First start: a pairing code for the first app, shown only here on the Tally computer.
  const firstPairingCode =
    !security.hasActiveDevices() && currentPolicy().superAdmin === null
      ? security.newPairingCode("local", null, "local").code
      : null;
  connection.start();
  return {
    connection,
    history,
    tally,
    writer,
    security,
    channel,
    keys,
    firstPairingCode,
    stop() {
      connection.stop();
      history.close();
      entries.close();
      security.close();
    },
  };
}

export { History } from "./history";
export { TallyService } from "./tally-service";
export { RequestHandler } from "./handler";
export { Writer, newReference, entryHash } from "./writer";
export { EntryStore } from "./entries";
export { SecurityStore } from "./security";
export { SecureChannel } from "./secure";
export { loadAgentKeys } from "./keys";
export { Sealer, dpapiProtector, fileProtector, defaultProtector, type Protector } from "./protect";
export { totpAt } from "./totp";
export { writePolicyFromEnv } from "./config";
export { enrol, loadIdentity, saveIdentity } from "./enrol";
export { formatRupees, balanceText } from "./format";

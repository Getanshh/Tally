import { seedPolicy, type WritePolicy } from "@tally-bridge/core";
import { loadAgentKeys } from "../src/keys";
import { SecureChannel } from "../src/secure";
import { SecurityStore } from "../src/security";

/** An in-memory security store and channel, with the policy seeded from `local`. */
export async function testChannel(local: WritePolicy, now: () => number = Date.now) {
  const security = await SecurityStore.open(":memory:", now);
  security.seedPolicy(seedPolicy(local));
  const keys = await loadAgentKeys(null);
  const channel = new SecureChannel(security, keys, local, now);
  const policy = () => security.policy()!;
  return { security, keys, channel, policy };
}

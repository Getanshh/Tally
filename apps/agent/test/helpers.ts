import {
  exportPublicKey,
  generateKeyPair,
  importPublicKey,
  open,
  pairingMac,
  seal,
  type Envelope,
} from "@tally-bridge/crypto";
import type { Request, Response, SecureCall } from "@tally-bridge/protocol";
import { totpAt } from "../src/totp";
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

/* ------------------------------------------------------------- app devices */

export interface SealedAnswer {
  ok: boolean;
  nonce: string;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

type Send = (operation: Request["operation"], userId: string, via?: "app" | "claude") => Promise<Response>;

let seq = 0;

/** A TallyBridge app installation: pairs, enrols an authenticator and calls through the sealed channel. */
export class AppDevice {
  deviceId = "";
  secret = "";
  private keys!: CryptoKeyPair;
  private publicKey = "";
  private agentPub!: CryptoKey;

  constructor(
    readonly userId: string,
    private readonly send: Send,
    private readonly agentKey: string,
    private readonly clock: () => number,
  ) {}

  /** Pair with a code from the store, then set up the authenticator. */
  async ready(security: SecurityStore, origin: "local" | "invite" = "local"): Promise<this> {
    this.keys = await generateKeyPair(false);
    this.publicKey = await exportPublicKey(this.keys.publicKey);
    const code = security.newPairingCode(origin, origin === "local" ? null : this.userId, "local").code;
    const mac = await pairingMac(code, "device", this.publicKey, this.agentKey);
    const r = await this.send(
      {
        op: "pair",
        params: { devicePublicKey: this.publicKey, agentPublicKey: this.agentKey, deviceName: "Test", mac },
      },
      this.userId,
    );
    if (!r.ok) throw new Error(`pairing failed: ${r.error?.message}`);
    this.deviceId = (r.data as { deviceId: string }).deviceId;
    this.agentPub = await importPublicKey(this.agentKey);
    const begin = await this.call({ call: "authenticator.begin" });
    this.secret = begin.data!.secret as string;
    const conf = await this.call({ call: "authenticator.confirm", code: this.code() });
    if (!conf.ok) throw new Error(`enrolment failed: ${conf.error?.message}`);
    return this;
  }

  /** The current authenticator code (tests move the clock 30 s between uses). */
  code(): string {
    return totpAt(this.secret, this.clock());
  }

  async call(body: SecureCall): Promise<SealedAnswer> {
    const envelope = await seal(this.keys.privateKey, this.agentPub, "toAgent", this.deviceId, {
      nonce: `n_${String(++seq).padStart(10, "0")}`,
      at: new Date(this.clock()).toISOString(),
      body,
    });
    const r = await this.send({ op: "secure", params: { deviceId: this.deviceId, envelope } }, this.userId);
    if (!r.ok) return { ok: false, nonce: "", error: { code: "OUTER", message: r.error?.message ?? "" } };
    const env = (r.data as { envelope: Envelope }).envelope;
    return (await open(this.keys.privateKey, this.agentPub, "toDevice", this.deviceId, env)) as SealedAnswer;
  }
}

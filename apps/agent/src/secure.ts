/**
 * Pairing and the end-to-end encrypted channel between the TallyBridge apps and this agent.
 *
 * The cloud relays `pair` and `secure` requests but can't read or forge them: pairing needs a
 * one-time code that never passes through the cloud, and every later message is sealed with keys
 * only the device and the agent hold (packages/crypto). Authenticator codes, backup codes and
 * policy changes travel only inside this channel (safety rules 1 and 12).
 */
import {
  E2EError,
  fingerprint,
  importPublicKey,
  open,
  pairingMac,
  sameString,
  seal,
} from "@tally-bridge/crypto";
import {
  OPERATION_KEYS,
  SecureRequestSchema,
  type Actor,
  type PairParams,
  type SecureCall,
  type SecureParams,
  type SecureResponse,
} from "@tally-bridge/protocol";
import { policyChangeProblems, roleOf, type WritePolicy } from "@tally-bridge/core";
import { TallyError } from "@tally-bridge/tally-client";
import { randomBytes } from "node:crypto";
import type { History } from "./history";
import type { AgentKeys } from "./keys";
import type { Writer, WriteOutcome } from "./writer";
import type { CodeCheck, Device, SecurityStore } from "./security";
import { otpauthUri } from "./totp";

/** A sealed request must be this fresh, and its nonce is remembered for twice as long. */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;

export type ChannelOutcome =
  | { ok: true; data: Record<string, unknown>; detail: Record<string, unknown>; op?: string }
  | {
      ok: false;
      code: "NOT_ALLOWED" | "BAD_REQUEST";
      message: string;
      detail: Record<string, unknown>;
      op?: string;
    };

type InnerError = NonNullable<SecureResponse["error"]>["code"];
type CallResult =
  | { ok: true; data: Record<string, unknown>; detail?: Record<string, unknown> }
  | { ok: false; code: InnerError; message: string; detail?: Record<string, unknown> };

const refuse = (code: InnerError, message: string): CallResult => ({ ok: false, code, message });
const fromCheck = (c: Exclude<CodeCheck, { ok: true }>): CallResult =>
  refuse(
    c.reason === "LOCKED" ? "LOCKED" : c.reason === "NOT_ENROLLED" ? "NOT_ALLOWED" : "CODE_INVALID",
    c.message,
  );

/** What the Approval Centre needs from the Writer. */
export type ApprovalDesk = Pick<Writer, "approvalsFor" | "canDecide" | "approve" | "reject">;
export type BulkWriter = Pick<Writer, "prepare" | "post">;

export interface ChannelServices {
  desk?: ApprovalDesk;
  history?: History;
  /** Bulk import: the same prepare/post as single entries, one history entry per row. */
  bulk?: BulkWriter;
}

const bulkRequestId = () => `req_bulk_${randomBytes(9).toString("base64url")}`;

/** History status of one write, as the request handler records single entries. */
const writeStatus = (w: WriteOutcome): "ok" | "refused" | "error" =>
  w.ok ? "ok" : w.code === "NOT_ALLOWED" || w.code === "POLICY_DENIED" ? "refused" : "error";

/** After these, Tally's state is uncertain or it is unreachable: the rest of the batch isn't sent. */
const STOP_CODES = new Set(["TALLY_TIMEOUT", "OUTCOME_UNKNOWN", "TALLY_ERROR"]);

const fromWrite = (w: WriteOutcome): CallResult =>
  w.ok
    ? { ok: true, data: w.data, detail: w.detail }
    : {
        ok: false,
        code:
          w.code === "NOT_ALLOWED" || w.code === "POLICY_DENIED"
            ? "NOT_ALLOWED"
            : w.code === "TALLY_TIMEOUT"
              ? "OUTCOME_UNKNOWN"
              : w.code === "RECORD_CHANGED" ||
                  w.code === "TALLY_ERROR" ||
                  w.code === "FAILED_VERIFY" ||
                  w.code === "OUTCOME_UNKNOWN"
                ? w.code
                : "BAD_REQUEST",
        message: w.message,
        detail: { ...w.detail, writeError: w.code },
      };

export interface ChannelEvents {
  policyApplied?(version: number): void;
  devicePaired?(deviceId: string): void;
  deviceRevoked?(deviceId: string): void;
}

export class SecureChannel {
  constructor(
    private readonly store: SecurityStore,
    private readonly keys: AgentKeys,
    private readonly local: WritePolicy,
    private readonly now: () => number = Date.now,
    private readonly events: ChannelEvents = {},
    private services: ChannelServices = {},
  ) {}

  /** Attach the Writer and history after they are made (they and the channel refer to each other). */
  attach(services: ChannelServices): void {
    this.services = { ...this.services, ...services };
  }

  /** No app paired yet: the Tally computer shows a pairing code for the first one. */
  get pairingOpen(): boolean {
    return !this.store.hasActiveDevices();
  }

  /* ------------------------------------------------------------------- pairing */

  async pair(p: PairParams, actor: Actor | undefined): Promise<ChannelOutcome> {
    const fail = (message: string, detail: Record<string, unknown> = {}): ChannelOutcome => ({
      ok: false,
      code: "NOT_ALLOWED",
      message,
      detail: { deviceName: p.deviceName, ...detail },
    });
    if (!actor || actor.via !== "app") return fail("Pairing is done from the TallyBridge app.");
    if (!sameString(p.agentPublicKey, this.keys.publicKeyB64))
      return fail(
        "The app was given a key that isn't this agent's, so pairing was refused. Check that you're connecting to the right company, and tell TallyBridge support.",
        { outcome: "WRONG_AGENT_KEY" },
      );
    let match = null;
    for (const c of this.store.livePairingCodes()) {
      const want = await pairingMac(c.code, "device", p.devicePublicKey, this.keys.publicKeyB64);
      if (sameString(want, p.mac)) match = c;
    }
    if (!match) {
      const { cancelled } = this.store.pairingFailed();
      return fail(
        cancelled
          ? "That pairing code didn't match. After several wrong tries every open pairing code was cancelled; make a new one."
          : "That pairing code didn't match, or it has expired. Check it and try again, or make a new one.",
        { outcome: cancelled ? "CODES_CANCELLED" : "NO_MATCH" },
      );
    }
    this.store.usePairingCode(match.id);
    if (match.userId && match.userId !== actor.userId)
      return fail("This pairing code was made for someone else. Ask the Super Admin for your own.", {
        outcome: "WRONG_USER",
      });
    if (this.store.deviceByKey(p.devicePublicKey))
      return fail("This app installation is already paired.", { outcome: "ALREADY_PAIRED" });
    this.store.pairingSucceeded();
    const device = this.store.addDevice(actor.userId, p.deviceName, p.devicePublicKey);

    // The first person to pair from the Tally computer becomes the Super Admin (setup).
    let policy = this.policy();
    let becameSuperAdmin = false;
    if (policy.superAdmin === null && match.origin === "local") {
      const { version: _v, updatedAt: _u, updatedBy: _b, ...draft } = policy;
      policy = this.store.savePolicy({ ...draft, superAdmin: actor.userId }, "local");
      becameSuperAdmin = true;
      this.events.policyApplied?.(policy.version);
    }
    this.events.devicePaired?.(device.deviceId);
    return {
      ok: true,
      data: {
        deviceId: device.deviceId,
        userId: device.userId,
        role: roleOf(policy, actor.userId),
        agentMac: await pairingMac(match.code, "agent", this.keys.publicKeyB64, p.devicePublicKey),
        agentFingerprint: this.keys.fingerprint,
      },
      detail: {
        deviceId: device.deviceId,
        deviceName: device.name,
        deviceFingerprint: await fingerprint(p.devicePublicKey),
        codeOrigin: match.origin,
        becameSuperAdmin,
        outcome: "PAIRED",
      },
    };
  }

  /* ------------------------------------------------------------ secure channel */

  async secure(p: SecureParams, actor: Actor | undefined): Promise<ChannelOutcome> {
    const device = this.store.device(p.deviceId);
    const fail = (message: string, outcome: string): ChannelOutcome => ({
      ok: false,
      code: "NOT_ALLOWED",
      message,
      detail: { deviceId: p.deviceId, outcome },
    });
    if (!device || device.revokedAt)
      return fail("This app isn't paired with the agent (or was removed). Pair it again.", "NOT_PAIRED");
    if (!actor || actor.userId !== device.userId)
      return fail("This device is paired to a different person.", "WRONG_USER");

    const devicePub = await importPublicKey(device.publicKey);
    let raw: unknown;
    try {
      raw = await open(this.keys.privateKey, devicePub, "toAgent", device.deviceId, p.envelope);
    } catch (err) {
      if (err instanceof E2EError) return fail(err.message, "UNREADABLE");
      throw err;
    }
    const parsed = SecureRequestSchema.safeParse(raw);
    const nonce = parsed.success
      ? parsed.data.nonce
      : typeof (raw as { nonce?: unknown })?.nonce === "string"
        ? String((raw as { nonce: string }).nonce).slice(0, 64)
        : "invalid_nonce";
    const reply = async (r: CallResult, call: string): Promise<ChannelOutcome> => {
      const body: SecureResponse = r.ok
        ? { nonce, ok: true, data: r.data }
        : { nonce, ok: false, error: { code: r.code, message: r.message } };
      const envelope = await seal(this.keys.privateKey, devicePub, "toDevice", device.deviceId, body);
      return {
        ok: true,
        op: `secure:${call}`,
        data: { envelope },
        detail: {
          deviceId: device.deviceId,
          ok: r.ok,
          ...(r.ok ? {} : { error: r.code, message: r.message }),
          ...(r.detail ?? {}),
        },
      };
    };
    if (!parsed.success) return reply(refuse("BAD_REQUEST", "The request wasn't understood."), "invalid");
    const req = parsed.data;
    const at = Date.parse(req.at);
    if (Math.abs(this.now() - at) > MAX_CLOCK_SKEW_MS)
      return reply(
        refuse(
          "STALE",
          "This device's clock is more than 5 minutes off, or the request is old. Check the time.",
        ),
        req.body.call,
      );
    if (!this.store.freshNonce(req.nonce, 2 * MAX_CLOCK_SKEW_MS))
      return reply(refuse("STALE", "This request was already received once."), req.body.call);
    this.store.touchDevice(device.deviceId);
    return reply(await this.call(req.body, device), req.body.call);
  }

  /* --------------------------------------------------------------------- calls */

  private policy() {
    const p = this.store.policy();
    if (!p) throw new Error("The agent has no permission policy yet.");
    return p;
  }

  private async call(c: SecureCall, device: Device): Promise<CallResult> {
    const me = device.userId;
    const policy = this.policy();
    const role = roleOf(policy, me);
    const superAdminOnly = (): CallResult | null =>
      role === "superAdmin" ? null : refuse("NOT_ALLOWED", "Only the Super Admin can do this.");

    switch (c.call) {
      case "whoami":
        return {
          ok: true,
          data: {
            userId: me,
            deviceId: device.deviceId,
            deviceName: device.name,
            role,
            authenticator: this.store.authenticatorStatus(me),
            policyVersion: policy.version,
            agentFingerprint: this.keys.fingerprint,
          },
        };

      case "authenticator.begin": {
        if (this.store.authenticatorStatus(me).enrolled)
          return refuse(
            "NOT_ALLOWED",
            "Your authenticator is already set up. To move it to a new phone, use a backup code or ask the Super Admin to reset it.",
          );
        const secret = this.store.beginEnrolment(me);
        return {
          ok: true,
          data: { secret, otpauthUri: otpauthUri(secret, "TallyBridge", me) },
          detail: { started: true },
        };
      }

      case "authenticator.confirm": {
        const r = this.store.confirmEnrolment(me, c.code);
        if (!r.ok) return fromCheck(r);
        if (!("backupCodes" in r)) return refuse("INTERNAL", "Setup didn't finish.");
        return { ok: true, data: { backupCodes: r.backupCodes }, detail: { enrolled: true } };
      }

      case "authenticator.recover": {
        const r = this.store.recoverWithBackupCode(me, c.backupCode);
        if (!r.ok) return fromCheck(r);
        return { ok: true, data: { cleared: true }, detail: { recoveredWithBackupCode: true } };
      }

      case "authenticator.reset": {
        const no = superAdminOnly();
        if (no) return no;
        if (c.userId === me)
          return refuse(
            "NOT_ALLOWED",
            "To reset your own authenticator, use one of your backup codes, or run the agent's reset command on the Tally computer.",
          );
        const check = this.store.verifyCode(me, c.code);
        if (!check.ok) return fromCheck(check);
        const had = this.store.resetAuthenticator(c.userId);
        return {
          ok: true,
          data: { userId: c.userId, cleared: had },
          detail: { target: c.userId, cleared: had },
        };
      }

      case "policy.get":
        return {
          ok: true,
          data: {
            policy,
            operationKeys: OPERATION_KEYS,
            local: {
              writeEnabled: this.local.writeEnabled,
              writeAllowedCompanies: this.local.writeAllowedCompanies,
              testCompaniesOnly: !this.local.allowNonTestCompanies,
            },
          },
        };

      case "policy.apply": {
        const no = superAdminOnly();
        if (no) return no;
        if (c.baseVersion !== policy.version)
          return refuse(
            "STALE",
            `Permissions changed (now version ${policy.version}) since you started editing. Reload and make your change again.`,
          );
        const problems = policyChangeProblems(policy, c.policy, me);
        if (problems.length) return refuse("BAD_REQUEST", problems.join(" "));
        const check = this.store.verifyCode(me, c.code);
        if (!check.ok) return fromCheck(check);
        const next = this.store.savePolicy(c.policy, me);
        this.events.policyApplied?.(next.version);
        return {
          ok: true,
          data: { policy: next },
          detail: { fromVersion: policy.version, version: next.version, policy: next },
        };
      }

      case "devices.list": {
        const list = role === "superAdmin" ? this.store.devices() : this.store.devices(me);
        return {
          ok: true,
          data: {
            devices: await Promise.all(
              list.map(async (d) => ({
                deviceId: d.deviceId,
                userId: d.userId,
                name: d.name,
                fingerprint: await fingerprint(d.publicKey),
                pairedAt: d.pairedAt,
                lastSeenAt: d.lastSeenAt,
                revokedAt: d.revokedAt,
                thisDevice: d.deviceId === device.deviceId,
              })),
            ),
          },
        };
      }

      case "devices.invite": {
        const no = superAdminOnly();
        if (no) return no;
        const check = this.store.verifyCode(me, c.code);
        if (!check.ok) return fromCheck(check);
        const pc = this.store.newPairingCode("invite", c.userId, me);
        // The code goes back only inside the encrypted reply; the history keeps who and when, not the code.
        return {
          ok: true,
          data: { pairingCode: pc.code, userId: c.userId, expiresAt: pc.expiresAt },
          detail: { invited: c.userId, expiresAt: pc.expiresAt },
        };
      }

      case "approvals.list": {
        const desk = this.services.desk;
        if (!desk) return refuse("INTERNAL", "The Approval Centre isn't available on this agent.");
        return { ok: true, data: { requests: desk.approvalsFor(me, c.filter, c.limit), role } };
      }

      case "approvals.decide": {
        const desk = this.services.desk;
        if (!desk) return refuse("INTERNAL", "The Approval Centre isn't available on this agent.");
        const can = desk.canDecide(c.previewId, c.requestHash, me, true);
        if (!can.ok) return refuse(can.code, can.message);
        const check = this.store.verifyCode(me, c.code);
        if (!check.ok) {
          const r = fromCheck(check);
          return { ...r, detail: { previewId: c.previewId, codeChecked: false } } as CallResult;
        }
        return fromWrite(await desk.approve(c.previewId, me));
      }

      case "approvals.reject": {
        const desk = this.services.desk;
        if (!desk) return refuse("INTERNAL", "The Approval Centre isn't available on this agent.");
        const can = desk.canDecide(c.previewId, c.requestHash, me, false);
        if (!can.ok) return refuse(can.code, can.message);
        return fromWrite(desk.reject(c.previewId, me, c.reason));
      }

      case "bulk.prepare": {
        const { bulk, history } = this.services;
        if (!bulk || !history) return refuse("INTERNAL", "Bulk import isn't available on this agent.");
        const results: Record<string, unknown>[] = [];
        for (const e of c.entries) {
          const started = Date.now();
          let w: WriteOutcome;
          try {
            w = await bulk.prepare({
              requestId: bulkRequestId(),
              requestedBy: me,
              ...(c.company ? { company: c.company } : {}),
              proposal: e.proposal,
            });
          } catch (err) {
            if (!(err instanceof TallyError)) throw err;
            // Tally unreachable or refused a read: say so plainly and check nothing more.
            results.push({ rows: e.rows, status: "notChecked", message: err.message });
            for (const rest of c.entries.slice(results.length))
              results.push({ rows: rest.rows, status: "notChecked", message: "Not checked (stopped)." });
            break;
          }
          history.append({
            userId: me,
            via: "app",
            source: `bulk:${c.fileName}`,
            summary: `Bulk import ${c.fileName}, rows ${e.rows}`,
            op: "bulk:prepare",
            detail: { rows: e.rows, proposal: e.proposal, ...w.detail },
            status: writeStatus(w),
            durationMs: Date.now() - started,
            error: w.ok ? null : w.message,
          });
          results.push(
            w.ok ? { rows: e.rows, ...w.data } : { rows: e.rows, status: "error", message: w.message },
          );
        }
        const count = (st: string) => results.filter((r) => r.status === st).length;
        return {
          ok: true,
          data: { results },
          detail: {
            fileName: c.fileName,
            entries: c.entries.length,
            ready: count("ready"),
            invalid: count("invalid"),
            blocked: count("blocked"),
          },
        };
      }

      case "bulk.post": {
        const { bulk, history } = this.services;
        if (!bulk || !history) return refuse("INTERNAL", "Bulk import isn't available on this agent.");
        const results: Record<string, unknown>[] = [];
        let stopped: string | null = null;
        // One at a time, in the order shown: Tally takes one import at a time anyway.
        for (const e of c.entries) {
          if (stopped) {
            results.push({ previewId: e.previewId, status: "notSent", message: stopped });
            continue;
          }
          const started = Date.now();
          let w: WriteOutcome;
          try {
            w = await bulk.post({ requestId: bulkRequestId(), requestedBy: me, ...e });
          } catch (err) {
            if (!(err instanceof TallyError)) throw err;
            w = { ok: false, code: "TALLY_ERROR", message: err.message, detail: { previewId: e.previewId } };
          }
          history.append({
            userId: me,
            via: "app",
            source: "bulk",
            summary: null,
            op: "bulk:post",
            detail: w.detail,
            status: writeStatus(w),
            durationMs: Date.now() - started,
            error: w.ok ? null : w.message,
          });
          results.push(
            w.ok
              ? { previewId: e.previewId, ...w.data }
              : { previewId: e.previewId, status: "error", code: w.code, message: w.message },
          );
          if (!w.ok && STOP_CODES.has(w.code))
            stopped =
              "Not sent: an earlier entry's outcome in Tally is uncertain. Check Tally, then try the rest again.";
        }
        return {
          ok: true,
          data: { results, stopped: stopped !== null },
          detail: { entries: c.entries.length, stopped: stopped !== null },
        };
      }

      case "history.list": {
        const history = this.services.history;
        if (!history) return refuse("INTERNAL", "The history isn't available on this agent.");
        // Users see their own history; Admins and the Super Admin everyone's (D27).
        const userId = role === "user" ? me : c.userId;
        return {
          ok: true,
          data: {
            entries: history.list({
              limit: c.limit,
              ...(c.beforeSeq !== undefined ? { beforeSeq: c.beforeSeq } : {}),
              ...(userId !== undefined ? { userId } : {}),
            }),
            intact: role === "user" ? null : history.verify() === null,
          },
        };
      }

      case "devices.revoke": {
        const target = this.store.device(c.deviceId);
        if (!target) return refuse("NOT_FOUND", "No such device.");
        if (target.userId !== me && role !== "superAdmin")
          return refuse("NOT_ALLOWED", "You can only remove your own devices.");
        this.store.revokeDevice(target.deviceId);
        this.events.deviceRevoked?.(target.deviceId);
        return {
          ok: true,
          data: { deviceId: target.deviceId, revoked: true },
          detail: { revoked: target.deviceId, owner: target.userId },
        };
      }
    }
  }
}

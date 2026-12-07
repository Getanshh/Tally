/**
 * Push notifications to the TallyBridge mobile app (Phase 3). The agent tells the cloud WHO should
 * look at the Approval Centre (user IDs only); the cloud sends a fixed message with no Tally data
 * (D26), and only to members of that same company (rule 11).
 * VERIFY: Expo push service (exp.host) in production, with the project's access token.
 */
export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, string>;
}

export interface PushSender {
  /** Returns tokens the push service says are no longer valid (to forget them). */
  send(messages: PushMessage[]): Promise<{ invalid: string[] }>;
}

export class NoPushSender implements PushSender {
  async send(): Promise<{ invalid: string[] }> {
    return { invalid: [] };
  }
}

/** Expo token format: ExponentPushToken[…] (or ExpoPushToken[…]). */
export const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;

export class ExpoPushSender implements PushSender {
  constructor(
    private readonly accessToken: string | null,
    private readonly url = "https://exp.host/--/api/v2/push/send",
  ) {}

  async send(messages: PushMessage[]): Promise<{ invalid: string[] }> {
    const invalid: string[] = [];
    for (let i = 0; i < messages.length; i += 100) {
      const chunk = messages.slice(i, i + 100);
      const res = await fetch(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
        },
        body: JSON.stringify(chunk.map((m) => ({ ...m, sound: "default", priority: "high" }))),
      });
      if (!res.ok) throw new Error(`Expo push service answered ${res.status}`);
      const out = (await res.json()) as { data?: { status: string; details?: { error?: string } }[] };
      (out.data ?? []).forEach((t, j) => {
        if (t.status === "error" && t.details?.error === "DeviceNotRegistered") invalid.push(chunk[j]!.to);
      });
    }
    return { invalid };
  }
}

/** The fixed texts. Never amounts, parties or anything else from Tally. */
export const PUSH_TEXT = {
  approvalPending: "A request is waiting for your approval. Open TallyBridge to look at it.",
  approvalDecided: "One of your requests was decided. Open TallyBridge to see what happened.",
} as const;

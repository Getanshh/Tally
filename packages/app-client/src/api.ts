/** The cloud API, the same for the desktop and mobile apps. Platform code supplies the URL and token. */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

export type Api = <T>(path: string, opts?: { method?: string; body?: unknown }) => Promise<T>;

/** `baseUrl` is e.g. "/api" (desktop, through the dev proxy) or "https://cloud.example/api" (mobile). */
export function createApi(baseUrl: string, token: () => string | null, fetchImpl: typeof fetch = fetch): Api {
  return async <T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> => {
    const t = token();
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
        headers: {
          ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
          ...(t ? { authorization: `Bearer ${t}` } : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });
    } catch {
      throw new ApiError("Can't reach TallyBridge. Check the internet connection.", 0, {});
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok)
      throw new ApiError(
        typeof body.error === "string" ? body.error : `Request failed (${res.status})`,
        res.status,
        body,
      );
    return body as T;
  };
}

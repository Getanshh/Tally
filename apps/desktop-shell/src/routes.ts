/**
 * How the shell answers requests from its window (no Electron imports, so it can be tested):
 *   app://desktop/api/...  → the TallyBridge cloud (only /api; nothing else is forwarded)
 *   app://desktop/...      → a file of the built desktop app, never outside its folder
 */
import { extname, join, normalize, sep } from "node:path";

export const APP_ORIGIN = "app://desktop";

export type Route =
  { kind: "api"; target: string } | { kind: "file"; path: string; type: string } | { kind: "notFound" };

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

export function route(requestUrl: string, appRoot: string, cloudUrl: string): Route {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return { kind: "notFound" };
  }
  if (`${url.protocol}//${url.host}` !== APP_ORIGIN) return { kind: "notFound" };
  if (url.pathname === "/api" || url.pathname.startsWith("/api/"))
    return { kind: "api", target: `${cloudUrl.replace(/\/$/, "")}${url.pathname}${url.search}` };
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    return { kind: "notFound" };
  }
  if (rel.includes("\0")) return { kind: "notFound" };
  const root = normalize(appRoot);
  const file = normalize(join(root, rel));
  if (file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep)) return { kind: "notFound" };
  // A path without a file extension is a screen of the single-page app.
  const ext = extname(file);
  if (!ext || file === root) return { kind: "file", path: join(root, "index.html"), type: TYPES[".html"]! };
  const type = TYPES[ext];
  return type ? { kind: "file", path: file, type } : { kind: "notFound" };
}

/** Headers never forwarded to the cloud from the window. */
export const DROP_REQUEST_HEADERS = ["cookie", "origin", "referer", "host"];

/** The page's Content-Security-Policy: only its own files, and /api through the shell. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

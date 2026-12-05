/** The shell serves only its own files and forwards only /api to the cloud. */
import { describe, expect, it } from "vitest";
import { join, sep } from "node:path";
import { CSP, route } from "../src/routes";

const ROOT = join("/opt", "tb", "desktop");
const CLOUD = "https://cloud.example.com/";

describe("desktop shell routes", () => {
  it("forwards /api (with its query) to the cloud and nothing else", () => {
    expect(route("app://desktop/api/companies/x/activity?limit=8", ROOT, CLOUD)).toEqual({
      kind: "api",
      target: "https://cloud.example.com/api/companies/x/activity?limit=8",
    });
    expect(route("app://desktop/apix", ROOT, CLOUD).kind).toBe("file");
    expect(route("app://desktop/mcp", ROOT, CLOUD).kind).toBe("file");
    expect(route("app://other/api/me", ROOT, CLOUD)).toEqual({ kind: "notFound" });
    expect(route("https://desktop/api/me", ROOT, CLOUD)).toEqual({ kind: "notFound" });
  });
  it("serves built files with their type, and screens as index.html", () => {
    expect(route("app://desktop/assets/index-abc.js", ROOT, CLOUD)).toEqual({
      kind: "file",
      path: join(ROOT, "assets", "index-abc.js"),
      type: "text/javascript; charset=utf-8",
    });
    expect(route("app://desktop/", ROOT, CLOUD)).toMatchObject({ path: join(ROOT, "index.html") });
    expect(route("app://desktop/approvals", ROOT, CLOUD)).toMatchObject({ path: join(ROOT, "index.html") });
    expect(route("app://desktop/secret.exe", ROOT, CLOUD)).toEqual({ kind: "notFound" });
  });
  it("never leaves the app folder", () => {
    for (const p of [
      "/../../etc/passwd.json",
      "/%2e%2e/%2e%2e/x.js",
      "/..%2f..%2fx.js",
      "/a/%2e%2e/%2e%2e/%2e%2e/x.css",
      "/%00.js",
      "/%E0%A4%A.js",
      "/..%5c..%5cx.js",
    ]) {
      const r = route(`app://desktop${p}`, ROOT, CLOUD);
      if (r.kind === "file") expect(r.path.startsWith(ROOT + sep)).toBe(true);
    }
  });
  it("allows scripts only from the app itself", () => {
    expect(CSP).toContain("script-src 'self'");
    expect(CSP).not.toContain("unsafe-eval");
    expect(CSP).toContain("frame-ancestors 'none'");
  });
});

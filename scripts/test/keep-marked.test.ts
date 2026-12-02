import { describe, expect, it } from "vitest";
import { keepMarkedVouchers } from "../lib/keep-marked";

const vch = (ref: string | null, narr = "x") =>
  `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Sales"><DATE>20250402</DATE>${ref === null ? "" : `<REFERENCE>${ref}</REFERENCE>`}<NARRATION>${narr}</NARRATION></VOUCHER></TALLYMESSAGE>`;
const env = (body: string) =>
  `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA>${body}</DATA></BODY></ENVELOPE>`;

describe("keepMarkedVouchers", () => {
  it("keeps only SAMPLE vouchers (by Reference or Narration) and the envelope", () => {
    const xml = env(
      [vch("INV-1"), vch("SAMPLE-07"), vch(null, "test sample-12 entry"), vch("SAMPLES?no")].join(""),
    );
    const r = keepMarkedVouchers(xml, "SAMPLE");
    expect(r.kept).toBe(3);
    expect(r.dropped).toBe(1);
    expect(r.xml).not.toContain("INV-1");
    expect(r.xml.startsWith("<ENVELOPE><HEADER>")).toBe(true);
    expect(r.xml.endsWith("</DATA></BODY></ENVELOPE>")).toBe(true);
  });
  it("leaves a response without vouchers untouched", () => {
    const xml = env("<COLLECTION/>");
    expect(keepMarkedVouchers(xml, "SAMPLE")).toEqual({ xml, kept: 0, dropped: 0 });
  });
});

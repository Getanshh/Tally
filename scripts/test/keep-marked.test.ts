import { describe, expect, it } from "vitest";
import { keepMarkedVouchers, keepVouchersByKey } from "../lib/keep-marked";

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

describe("keepVouchersByKey", () => {
  it("keeps exactly the chosen type|number vouchers", () => {
    const v = (type: string, no: string) =>
      `<TALLYMESSAGE><VOUCHER VCHTYPE="${type}"><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${no}</VOUCHERNUMBER></VOUCHER></TALLYMESSAGE>`;
    const xml = env([v("Sales", "1"), v("Sales", "2"), v("Receipt", "1")].join(""));
    const r = keepVouchersByKey(xml, new Set(["Sales|2", "Receipt|1"]));
    expect(r).toMatchObject({ kept: 2, dropped: 1 });
    expect(r.xml).not.toContain(
      '<VOUCHERNUMBER>1</VOUCHERNUMBER></VOUCHER></TALLYMESSAGE><TALLYMESSAGE><VOUCHER VCHTYPE="Sales">',
    );
    expect(r.xml).toContain("<VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>");
  });
});

describe("keepVouchersByKey on a collection export", () => {
  it("filters bare VOUCHER elements too", () => {
    const v = (type: string, no: string) =>
      `<VOUCHER REMOTEID="x"><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${no}</VOUCHERNUMBER></VOUCHER>`;
    const xml = `<ENVELOPE><BODY><DATA><COLLECTION>${v("Sales", "1")}${v("Sales", "2")}</COLLECTION></DATA></BODY></ENVELOPE>`;
    const r = keepVouchersByKey(xml, new Set(["Sales|2"]));
    expect(r).toMatchObject({ kept: 1, dropped: 1 });
    expect(r.xml).toContain("<COLLECTION><VOUCHER");
    expect(r.xml).toContain("</VOUCHER></COLLECTION>");
  });
});

import { describe, expect, it } from "vitest";
import { indexRows, isMarked, isoFromYmd } from "../lib/index-rows";

describe("indexRows", () => {
  it("reads identity fields and spots SAMPLE markers", () => {
    const xml = `<COLLECTION><VOUCHER REMOTEID="a"><DATE TYPE="Date">20250402</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>12</VOUCHERNUMBER><REFERENCE>SAMPLE-09</REFERENCE></VOUCHER>
      <VOUCHER><DATE TYPE="Date">20250403</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><NARRATION>sample-20 receipt</NARRATION></VOUCHER>
      <VOUCHER><DATE>20250403</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><REFERENCE>INV-1</REFERENCE></VOUCHER></COLLECTION>`;
    const rows = indexRows(xml);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      date: "20250402",
      type: "Sales",
      number: "12",
      reference: "SAMPLE-09",
      narration: "",
      optional: false,
      cancelled: false,
    });
    expect(rows.filter((r) => isMarked(r, "SAMPLE")).map((r) => r.date)).toEqual(["20250402", "20250403"]);
    expect(isoFromYmd("20250402")).toBe("2025-04-02");
  });
});

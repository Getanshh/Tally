import { describe, expect, it } from "vitest";
import { describeDates, voucherDates } from "../lib/voucher-dates";

describe("voucherDates", () => {
  it("counts each voucher by its own DATE, ignoring nested dates", () => {
    const xml = `<DATA><TALLYMESSAGE><VOUCHER VCHTYPE="Sales"><DATE TYPE="Date">20250401</DATE><BILLALLOCATIONS.LIST><DATE>20240101</DATE></BILLALLOCATIONS.LIST></VOUCHER></TALLYMESSAGE>
      <TALLYMESSAGE><VOUCHER VCHTYPE="Receipt"><DATE TYPE="Date">20250401</DATE></VOUCHER></TALLYMESSAGE>
      <TALLYMESSAGE><VOUCHER VCHTYPE="Sales"><DATE TYPE="Date">20250402</DATE></VOUCHER></TALLYMESSAGE></DATA>`;
    const c = voucherDates(xml);
    expect([...c.entries()]).toEqual([
      ["20250401", 2],
      ["20250402", 1],
    ]);
    expect(describeDates(c)).toBe("3 vouchers on 2 date(s), 20250401..20250402");
    expect(describeDates(voucherDates("<DATA/>"))).toBe("0 vouchers");
  });
});

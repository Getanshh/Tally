import { describe, expect, it } from "vitest";
import type { AccountingVoucherProposal, PartyProposal } from "@tally-bridge/protocol";
import {
  DEFAULT_WRITE_POLICY,
  Masters,
  checkAccountingVoucher,
  checkGstin,
  checkNewParty,
  decideWrite,
  formatRupees,
  gstinCheckChar,
  looksLikeSameParty,
  parseRupees,
  type MasterSnapshot,
} from "../src";

const validGstin = (first14: string) => first14 + gstinCheckChar(first14);
const GJ = validGstin("24ABCDE1234F1Z");
const MH = validGstin("27ABCDE1234F1Z");

const snapshot: MasterSnapshot = {
  company: "Demo TEST",
  booksFrom: "2026-04-01",
  groups: [
    { name: "Current Assets", parent: "Primary", reservedName: "Current Assets" },
    { name: "Sundry Debtors", parent: "Current Assets", reservedName: "Sundry Debtors" },
    { name: "Distributors", parent: "Sundry Debtors", reservedName: null },
    { name: "Current Liabilities", parent: "Primary", reservedName: "Current Liabilities" },
    { name: "Sundry Creditors", parent: "Current Liabilities", reservedName: "Sundry Creditors" },
    { name: "Bank Accounts", parent: "Current Assets", reservedName: "Bank Accounts" },
    { name: "Cash-in-Hand", parent: "Current Assets", reservedName: "Cash-in-Hand" },
    { name: "Indirect Expenses", parent: "Primary", reservedName: "Indirect Expenses" },
    { name: "Loop A", parent: "Loop B", reservedName: null },
    { name: "Loop B", parent: "Loop A", reservedName: null },
  ],
  ledgers: [
    { name: "Shree Ram Traders", group: "Distributors", gstin: GJ, state: "Gujarat", billWise: true },
    { name: "Ram Traders", group: "Sundry Debtors", gstin: null, state: "Gujarat", billWise: false },
    { name: "Sugar Supplier", group: "Sundry Creditors", gstin: null, state: "Gujarat", billWise: true },
    { name: "HDFC Bank", group: "Bank Accounts", gstin: null, state: null, billWise: null },
    { name: "Cash", group: "Cash-in-Hand", gstin: null, state: null, billWise: null },
    { name: "Office Expenses", group: "Indirect Expenses", gstin: null, state: null, billWise: null },
  ],
  voucherTypes: [
    { name: "Receipt", parent: "Receipt", reservedName: "Receipt", active: true },
    { name: "Receipt - HDFC", parent: "Receipt", reservedName: null, active: true },
    { name: "Payment", parent: "Payment", reservedName: "Payment", active: true },
    { name: "Contra", parent: "Contra", reservedName: "Contra", active: true },
    { name: "Journal", parent: "Journal", reservedName: "Journal", active: true },
    { name: "Old Journal", parent: "Journal", reservedName: null, active: false },
  ],
};
const m = new Masters(snapshot);
const opts = { educational: false, today: "2026-12-05" };

const receipt = (over: Partial<AccountingVoucherProposal> = {}): AccountingVoucherProposal => ({
  kind: "accountingVoucher",
  voucherClass: "receipt",
  voucherType: "Receipt",
  date: "2026-06-15",
  entries: [
    { ledger: "HDFC Bank", side: "Dr", amount: "1,00,000" },
    { ledger: "Shree Ram Traders", side: "Cr", amount: 100000 },
  ],
  ...over,
});

describe("money", () => {
  it("parses rupees exactly into paise", () => {
    expect(parseRupees("1,00,000")).toBe(10_000_000);
    expect(parseRupees("₹ 2,500.5")).toBe(250_050);
    expect(parseRupees(1234.56)).toBe(123_456);
    expect(parseRupees("Rs. 10")).toBe(1000);
    // 0.1 + 0.2 is 0.30000000000000004: refused rather than silently rounded.
    expect(() => parseRupees(0.1 + 0.2)).toThrow();
  });
  it("refuses zero, negatives, extra decimals and junk", () => {
    for (const bad of ["0", "-5", "1.234", "ten", "", "1e5"]) expect(() => parseRupees(bad)).toThrow();
    expect(() => parseRupees(1e21)).toThrow();
  });
  it("formats Indian style", () => {
    expect(formatRupees(10_000_000)).toBe("₹1,00,000.00");
    expect(formatRupees(5)).toBe("₹0.05");
  });
});

describe("GSTIN", () => {
  it("accepts a valid GSTIN and works out the state", () => {
    expect(checkGstin(GJ.toLowerCase())).toMatchObject({ ok: true, state: "Gujarat", pan: "ABCDE1234F" });
  });
  it("catches typing mistakes, bad shapes and unknown state codes", () => {
    const typo = GJ.slice(0, 14) + (GJ[14] === "A" ? "B" : "A");
    expect(checkGstin(typo).ok).toBe(false);
    expect(checkGstin("24ABCDE1234F1Y5").ok).toBe(false);
    expect(checkGstin(validGstin("99ABCDE1234F1Z")).ok).toBe(false);
  });
});

describe("masters", () => {
  it("works out ledger natures through sub-groups, and survives loops", () => {
    expect(m.ledgerNature("Shree Ram Traders")).toBe("debtor");
    expect(m.ledgerNature("HDFC Bank")).toBe("bank");
    expect(m.ledgerNature("Office Expenses")).toBe("other");
    expect(m.groupNature("Loop A")).toBe("other");
  });
  it("finds the base type of custom voucher types", () => {
    expect(m.baseVoucherType("Receipt - HDFC")).toBe("Receipt");
    expect(m.baseVoucherType("Nope")).toBeNull();
  });
});

describe("accounting vouchers", () => {
  it("accepts a receipt and recomputes everything in paise", () => {
    const r = checkAccountingVoucher(receipt(), m, opts);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      voucherType: "Receipt",
      partyLedger: "Shree Ram Traders",
      totalPaise: 10_000_000,
      company: "Demo TEST",
    });
    expect(r.value.lines[1]).toMatchObject({ nature: "debtor", billRef: { type: "onAccount" } });
    expect(r.warnings.join(" ")).toContain("On Account");
  });

  it("never guesses a ledger or voucher type: no exact match → candidates", () => {
    const r = checkAccountingVoucher(
      receipt({
        voucherType: "receipt",
        entries: [
          { ledger: "HDFC Bank", side: "Dr", amount: 10 },
          { ledger: "shree ram traders", side: "Cr", amount: 10 },
        ],
      }),
      m,
      opts,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.find((i) => i.field === "voucherType")?.candidates).toContain("Receipt");
    expect(r.issues.find((i) => i.field === "entries[1].ledger")?.candidates).toContain("Shree Ram Traders");
  });

  it("debits must equal credits", () => {
    const r = checkAccountingVoucher(
      receipt({
        entries: [
          { ledger: "HDFC Bank", side: "Dr", amount: "100.00" },
          { ledger: "Shree Ram Traders", side: "Cr", amount: "100.01" },
        ],
      }),
      m,
      opts,
    );
    expect(r.ok).toBe(false);
  });

  it("checks the voucher class: receipt into bank, payment from bank, contra cash↔bank, no bank in journals", () => {
    const bad = (p: Partial<AccountingVoucherProposal>) => checkAccountingVoucher(receipt(p), m, opts).ok;
    expect(
      bad({
        entries: [
          { ledger: "Office Expenses", side: "Dr", amount: 5 },
          { ledger: "Shree Ram Traders", side: "Cr", amount: 5 },
        ],
      }),
    ).toBe(false);
    expect(bad({ voucherClass: "payment", voucherType: "Payment" })).toBe(false);
    expect(
      bad({
        voucherClass: "payment",
        voucherType: "Payment",
        entries: [
          { ledger: "Sugar Supplier", side: "Dr", amount: 5, billRef: { type: "against", name: "B-1" } },
          { ledger: "HDFC Bank", side: "Cr", amount: 5 },
        ],
      }),
    ).toBe(true);
    expect(
      bad({
        voucherClass: "contra",
        voucherType: "Contra",
        entries: [
          { ledger: "Cash", side: "Dr", amount: 5 },
          { ledger: "HDFC Bank", side: "Cr", amount: 5 },
        ],
      }),
    ).toBe(true);
    expect(bad({ voucherClass: "contra", voucherType: "Contra" })).toBe(false);
    expect(bad({ voucherClass: "journal", voucherType: "Journal" })).toBe(false);
    expect(bad({ voucherType: "Payment" })).toBe(false);
    expect(bad({ voucherClass: "journal", voucherType: "Old Journal" })).toBe(false);
  });

  it("refuses bill references on ledgers without bill-wise details", () => {
    const r = checkAccountingVoucher(
      receipt({
        entries: [
          { ledger: "HDFC Bank", side: "Dr", amount: 5 },
          { ledger: "Ram Traders", side: "Cr", amount: 5, billRef: { type: "against", name: "X" } },
        ],
      }),
      m,
      opts,
    );
    expect(r.ok).toBe(false);
  });

  it("dates: not before the books; Educational mode only the 1st, 2nd or 31st", () => {
    expect(checkAccountingVoucher(receipt({ date: "2026-03-31" }), m, opts).ok).toBe(false);
    expect(checkAccountingVoucher(receipt(), m, { ...opts, educational: true }).ok).toBe(false);
    expect(
      checkAccountingVoucher(receipt({ date: "2026-07-31" }), m, { ...opts, educational: true }).ok,
    ).toBe(true);
    const future = checkAccountingVoucher(receipt({ date: "2027-01-01" }), m, opts);
    expect(future.ok && future.warnings.some((w) => w.includes("future"))).toBe(true);
  });
});

describe("new parties", () => {
  const party = (over: Partial<PartyProposal> = {}): PartyProposal => ({
    kind: "party",
    name: "Sagar Foods",
    group: "Sundry Debtors",
    gstin: MH,
    ...over,
  });

  it("creates a party with the state taken from the GSTIN", () => {
    const r = checkNewParty(party(), m);
    expect(r.ok && r.value).toMatchObject({
      state: "Maharashtra",
      registrationType: "Regular",
      nature: "debtor",
      applicableFrom: "2026-04-01",
    });
  });

  it("refuses the same name, a very similar name, or the same GSTIN", () => {
    expect(checkNewParty(party({ name: "ram traders", gstin: undefined, state: "Gujarat" }), m).ok).toBe(
      false,
    );
    const similar = checkNewParty(
      party({ name: "Shree Ram Traders Pvt. Ltd.", gstin: undefined, state: "Gujarat" }),
      m,
    );
    expect(!similar.ok && similar.issues[0]?.candidates).toEqual(["Shree Ram Traders"]);
    const dupGstin = checkNewParty(party({ gstin: GJ }), m);
    expect(!dupGstin.ok && dupGstin.issues.some((i) => i.field === "gstin")).toBe(true);
  });

  it("needs a party group, a state, and a GSTIN that matches the state", () => {
    expect(checkNewParty(party({ group: "Indirect Expenses" }), m).ok).toBe(false);
    expect(checkNewParty(party({ gstin: undefined }), m).ok).toBe(false);
    expect(checkNewParty(party({ state: "Gujarat" }), m).ok).toBe(false);
    expect(checkNewParty(party({ gstin: undefined, state: "orissa" }), m)).toMatchObject({
      ok: true,
      value: { state: "Odisha", registrationType: "Unregistered" },
    });
    expect(
      checkNewParty(party({ gstin: undefined, state: "Gujarat", gstRegistrationType: "Regular" }), m).ok,
    ).toBe(false);
  });

  it("near-duplicate detection", () => {
    expect(looksLikeSameParty("M/s. Shah & Co.", "Shah and Company")).toBe(true);
    expect(looksLikeSameParty("Sagarmal Traders", "Sagarmal Tradres")).toBe(true);
    expect(looksLikeSameParty("Shah Traders", "Shiv Traders")).toBe(false);
  });
});

describe("write policy", () => {
  const on = {
    ...DEFAULT_WRITE_POLICY,
    writeEnabled: true,
    writeAllowedCompanies: ["Demo TEST", "Demo Live"],
    allowedVoucherTypes: ["Receipt"],
  };
  const v = (over: object = {}) => ({
    kind: "accountingVoucher" as const,
    company: "Demo TEST",
    voucherType: "Receipt",
    amountPaise: 100,
    ...over,
  });

  it("is off by default", () => {
    expect(decideWrite(DEFAULT_WRITE_POLICY, v())).toMatchObject({ allowed: false, level: "off" });
  });
  it("allows only listed companies and voucher types, and only TEST companies in development", () => {
    expect(decideWrite(on, v())).toEqual({ allowed: true, level: "direct" });
    expect(decideWrite(on, v({ company: "Other TEST" })).allowed).toBe(false);
    expect(decideWrite(on, v({ voucherType: "Payment" })).allowed).toBe(false);
    expect(decideWrite(on, v({ company: "Demo Live" })).allowed).toBe(false);
    expect(decideWrite({ ...on, allowNonTestCompanies: true }, v({ company: "Demo Live" })).allowed).toBe(
      true,
    );
  });
  it("entries above the cap need an approval", () => {
    expect(decideWrite({ ...on, directCapPaise: 99 }, v())).toMatchObject({
      allowed: false,
      level: "approval",
    });
  });
  it("parties: direct by default, can be switched off", () => {
    expect(decideWrite(on, { kind: "party", company: "Demo TEST" }).allowed).toBe(true);
    expect(
      decideWrite({ ...on, partyCreation: "off" }, { kind: "party", company: "Demo TEST" }).allowed,
    ).toBe(false);
  });
});

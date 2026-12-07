import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_FIXTURES_DIR,
  extractRequestKey,
  loadFixtures,
  matchFixture,
  startMockTally,
  type MockTally,
} from "../src";
import {
  buildExportEnvelope,
  decodeTallyResponse,
  parseImportResult,
  requestCatalog,
} from "@tally-bridge/tally-client";

let mock: MockTally | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

describe("fixture loading & matching", () => {
  it("loads the synthetic fixtures and flags them as synthetic", () => {
    const fixtures = loadFixtures([DEFAULT_FIXTURES_DIR]);
    expect(fixtures.map((f) => f.meta.name).sort()).toEqual([
      "banner",
      "bills",
      "companies",
      "company-details",
      "day-book",
      "godowns",
      "groups",
      "ledger-balances",
      "ledgers-lite",
      "stock-balances",
      "stock-item-details",
      "stock-items-lite",
      "voucher-index",
      "voucher-types",
    ]);
    expect(fixtures.every((f) => f.meta.synthetic)).toBe(true);
  });

  it("extracts the request key from an envelope", () => {
    const xml = buildExportEnvelope(
      requestCatalog.report("Ram & Co", "Day Book", "2026-04-01", "2026-04-30"),
    );
    expect(extractRequestKey(xml)).toEqual({
      tallyRequest: "Export",
      type: "Data",
      id: "Day Book",
      company: "Ram & Co",
      fromDate: "1-Apr-2026",
      toDate: "30-Apr-2026",
    });
  });

  it("prefers the most specific matching fixture", () => {
    const dir = mkdtempSync(join(tmpdir(), "fx-"));
    const write = (name: string, match: object): void => {
      writeFileSync(join(dir, `${name}.meta.json`), JSON.stringify({ name, match, synthetic: true }));
      writeFileSync(join(dir, `${name}.response.xml`), `<R>${name}</R>`);
    };
    write("generic", { id: "Day Book" });
    write("specific", { id: "Day Book", company: "A", fromDate: "20260401" });
    const fixtures = loadFixtures([dir]);
    expect(matchFixture(fixtures, { id: "Day Book", company: "A", fromDate: "20260401" })?.meta.name).toBe(
      "specific",
    );
    expect(matchFixture(fixtures, { id: "Day Book", company: "B" })?.meta.name).toBe("generic");
    expect(matchFixture(fixtures, { id: "Trial Balance" })).toBeUndefined();
  });

  it("rejects invalid fixture metadata loudly", () => {
    const dir = mkdtempSync(join(tmpdir(), "fx-"));
    writeFileSync(join(dir, "bad.meta.json"), JSON.stringify({ name: "bad" }));
    writeFileSync(join(dir, "bad.response.xml"), "<R/>");
    expect(() => loadFixtures([dir])).toThrow(/Invalid fixture metadata/);
  });
});

describe("mock HTTP server", () => {
  it("serves the banner on GET", async () => {
    mock = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
    const res = await fetch(mock.url);
    expect(await res.text()).toContain("TallyPrime Server is Running");
  });

  it("replays in UTF-16LE when forced", async () => {
    mock = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR], forceEncoding: "utf-16le" });
    const res = await fetch(mock.url, {
      method: "POST",
      body: buildExportEnvelope(requestCatalog.loadedCompanies()),
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xfe]);
    expect(decodeTallyResponse(bytes).text).toContain("Charliee TEST (Synthetic)");
  });

  it("answers unmatched requests with a Tally-style STATUS 0 error", async () => {
    mock = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
    const res = await fetch(mock.url, {
      method: "POST",
      body: buildExportEnvelope(requestCatalog.ledgers("X")),
    });
    expect(res.headers.get("x-mock-tally-fixture")).toBe("unmatched");
    expect(await res.text()).toContain("<STATUS>0</STATUS>");
  });

  const voucherImport = (lines: string, type = "Receipt") =>
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST><TYPE>Data</TYPE><ID>Vouchers</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES><SVCURRENTCOMPANY>Charliee TEST (Synthetic)</SVCURRENTCOMPANY></STATICVARIABLES></DESC>` +
    `<DATA><TALLYMESSAGE><VOUCHER VCHTYPE="${type}" ACTION="Create"><DATE>20260401</DATE><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME>` +
    `<REFERENCE>TB-MOCK00001</REFERENCE>${lines}</VOUCHER></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
  const line = (ledger: string, amount: string) =>
    `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${ledger}</LEDGERNAME><ISDEEMEDPOSITIVE>${amount.startsWith("-") ? "Yes" : "No"}</ISDEEMEDPOSITIVE><AMOUNT>${amount}</AMOUNT></ALLLEDGERENTRIES.LIST>`;

  it("simulates voucher imports like Tally: unknown ledgers and unbalanced vouchers are refused", async () => {
    mock = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
    const post = async (xml: string) => (await fetch(mock!.url, { method: "POST", body: xml })).text();
    expect(
      parseImportResult(await post(voucherImport(line("HDFC Bank", "-10.00") + line("Nobody", "10.00"))))
        .lineErrors,
    ).toEqual(["Ledger 'Nobody' does not exist!"]);
    expect(await post(voucherImport(line("HDFC Bank", "-10.00") + line("Ram Traders", "9.00")))).toContain(
      "<ERRORS>1</ERRORS>",
    );
    expect(
      await post(voucherImport(line("HDFC Bank", "-10.00") + line("Ram Traders", "10.00"), "Nope")),
    ).toContain("does not exist");
    const ok = await post(voucherImport(line("HDFC Bank", "-10.00") + line("Ram Traders", "10.00")));
    expect(ok).toContain("<CREATED>1</CREATED>");
    expect(mock.imports.vouchers).toHaveLength(1);
    expect(mock.imports.vouchers[0]).toMatchObject({ number: "1", reference: "TB-MOCK00001" });
  });

  it("other non-export requests are refused", async () => {
    mock = await startMockTally({ fixturesDirs: [DEFAULT_FIXTURES_DIR] });
    const res = await fetch(mock.url, {
      method: "POST",
      body: "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Execute</TALLYREQUEST></HEADER></ENVELOPE>",
    });
    expect(await res.text()).toContain("Unknown Request");
  });
});

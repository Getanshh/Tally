/**
 * The pretend Tally's memory of what was imported: vouchers and ledgers created through the agent's
 * poster. Exports of vouchers and ledgers include them, so the agent's duplicate check and read-back
 * verification can be tested end to end. Behaviour is modelled on TallyPrime; it is NOT real Tally.
 */
import {
  asArray,
  attrOf,
  escapeXml,
  fromTallyDate,
  isNode,
  parseGroups,
  parseGodowns,
  parseLedgers,
  parseStockItems,
  parseTallyXml,
  parseVoucherTypes,
  textOf,
  type XmlNode,
} from "@tally-bridge/tally-client";
import type { Fixture } from "./fixtures";

export type ImportFault =
  /** Apply the import, then drop the connection before answering (the "unknown" case). */
  | "applyThenDrop"
  /** Refuse with a LINEERROR, applying nothing. */
  | "lineError"
  /** Apply, but store different amounts than were sent (to test read-back verification). */
  | "tamperAmount"
  /** Apply, but store a different rate on the first item line. */
  | "tamperRate";

interface StoredLine {
  ledger: string;
  deemedPositive: boolean;
  isParty: boolean;
  amount: string;
}

interface StoredItemLine {
  item: string;
  deemedPositive: boolean;
  rate: string;
  discount: string;
  amount: string;
  actualQty: string;
  billedQty: string;
  godown: string;
  ledger: string;
  /** ORDERNO in the batch allocation (purchase invoice against a PO). */
  orderNo: string;
}

interface StoredVoucher {
  date: string;
  type: string;
  number: string;
  reference: string;
  /** YYYYMMDD; purchase invoices carry the supplier's invoice date. */
  referenceDate: string;
  narration: string;
  party: string;
  lines: StoredLine[];
  /** Tag the ledger lines arrived in (invoices use LEDGERENTRIES.LIST). */
  ledgerTag: string;
  items: StoredItemLine[];
  guid: string;
  masterId: number;
  /** Raised on every alteration, as Tally does. */
  alterId: number;
  cancelled: boolean;
}

interface StoredLedger {
  name: string;
  parent: string;
  state: string;
  gstin: string;
  registrationType: string;
  alterId: number;
}

type VoucherBody = Omit<StoredVoucher, "number" | "guid" | "masterId" | "alterId" | "cancelled">;

const t = (n: XmlNode, tag: string): string => (textOf(n[tag]) ?? "").trim();

export class ImportState {
  readonly vouchers: StoredVoucher[] = [];
  readonly ledgers: StoredLedger[] = [];
  /** Set by tests; consumed by the next import. */
  nextFault: ImportFault | null = null;
  private masterId = 1000;
  private readonly knownLedgers = new Set<string>();
  private readonly knownGroups = new Set<string>();
  private readonly knownTypes = new Set<string>();
  private readonly knownItems = new Set<string>();
  private readonly knownGodowns = new Set<string>();

  constructor(fixtures: readonly Fixture[]) {
    const byId = (id: string) => fixtures.find((f) => f.meta.match.id === id);
    const parse = (id: string) => {
      const f = byId(id);
      return f ? parseTallyXml(f.response) : {};
    };
    for (const l of parseLedgers(parse("TBLedgersLite"))) this.knownLedgers.add(l.name);
    for (const g of parseGroups(parse("TBGroups"))) this.knownGroups.add(g.name);
    for (const v of parseVoucherTypes(parse("TBVoucherTypes"))) this.knownTypes.add(v.name);
    for (const i of parseStockItems(parse("TBStockItemsLite"))) this.knownItems.add(i.name);
    for (const g of parseGodowns(parse("TBGodowns"))) this.knownGodowns.add(g);
  }

  /** Handle an import envelope; returns the response body and whether to drop the connection. */
  handleImport(xml: string): { body: string; drop: boolean } {
    const fault = this.nextFault;
    this.nextFault = null;
    if (fault === "lineError")
      return { body: result({ errors: 1, lineError: "Mock Tally: refused (test fault)" }), drop: false };
    let root: XmlNode;
    try {
      root = parseTallyXml(xml);
    } catch {
      return { body: result({ errors: 1, lineError: "Could not parse the import" }), drop: false };
    }
    const env = root["ENVELOPE"];
    const body = isNode(env) ? env["BODY"] : undefined;
    const data = isNode(body) ? body["DATA"] : undefined;
    const msg = isNode(data) ? data["TALLYMESSAGE"] : undefined;
    if (!isNode(msg)) return { body: result({ errors: 1, lineError: "No TALLYMESSAGE" }), drop: false };

    const counts = { created: 0, altered: 0, deleted: 0, cancelled: 0 };
    let lastVch = "0";
    let lastMid = "0";
    for (const v of asArray(msg["VOUCHER"]).filter(isNode)) {
      const action = (attrOf(v, "ACTION") ?? "Create").trim();
      const r = action === "Create" ? this.createVoucher(v, fault) : this.changeVoucher(v, action, fault);
      if ("error" in r) return { body: result({ errors: 1, lineError: r.error }), drop: false };
      counts[r.counted]++;
      lastVch = String(r.masterId);
    }
    for (const l of asArray(msg["LEDGER"]).filter(isNode)) {
      const action = (attrOf(l, "ACTION") ?? "Create").trim();
      const r = action === "Alter" ? this.alterLedger(l) : this.createLedger(l);
      if ("error" in r) return { body: result({ errors: 1, lineError: r.error }), drop: false };
      counts[action === "Alter" ? "altered" : "created"]++;
      lastMid = String(r.masterId);
    }
    return { body: result({ ...counts, lastVch, lastMid }), drop: fault === "applyThenDrop" };
  }

  private createVoucher(
    v: XmlNode,
    fault: ImportFault | null,
  ): { masterId: number; counted: "created" } | { error: string } {
    const body = this.parseVoucher(v, fault);
    if ("error" in body) return body;
    const masterId = ++this.masterId;
    this.vouchers.push({
      ...body,
      number: String(this.vouchers.filter((x) => x.type === body.type).length + 1),
      guid: `mock-vch-${masterId}`,
      masterId,
      alterId: masterId,
      cancelled: false,
    });
    return { masterId, counted: "created" };
  }

  /**
   * Alter, cancel or delete a voucher picked by REMOTEID (only vouchers imported here). Modelled
   * on TallyPrime; VERIFY-ON-TALLY (W25, W26).
   */
  private changeVoucher(
    v: XmlNode,
    action: string,
    fault: ImportFault | null,
  ): { masterId: number; counted: "altered" | "deleted" | "cancelled" } | { error: string } {
    const guid = (attrOf(v, "REMOTEID") ?? "").trim();
    const i = this.vouchers.findIndex((x) => x.guid === guid);
    if (!guid || i < 0) return { error: `Voucher with GUID '${guid}' does not exist!` };
    const old = this.vouchers[i]!;
    if (action === "Delete") {
      this.vouchers.splice(i, 1);
      return { masterId: old.masterId, counted: "deleted" };
    }
    if (action === "Cancel") {
      if (old.cancelled) return { error: "Voucher is already cancelled!" };
      // Tally keeps a cancelled voucher's number and date but no amounts.
      Object.assign(old, {
        cancelled: true,
        lines: [],
        items: [],
        narration: t(v, "NARRATION") || old.narration,
        alterId: ++this.masterId,
      });
      return { masterId: old.masterId, counted: "cancelled" };
    }
    if (action !== "Alter") return { error: `Unknown ACTION '${action}'` };
    const body = this.parseVoucher(v, fault);
    if ("error" in body) return body;
    if (body.type !== old.type) return { error: "Voucher type cannot be changed by alteration!" };
    Object.assign(old, body, {
      number: t(v, "VOUCHERNUMBER") || old.number,
      alterId: ++this.masterId,
    });
    return { masterId: old.masterId, counted: "altered" };
  }

  private parseVoucher(v: XmlNode, fault: ImportFault | null): VoucherBody | { error: string } {
    const type = t(v, "VOUCHERTYPENAME");
    if (!this.knownTypes.has(type)) return { error: `Voucher Type '${type}' does not exist!` };
    const lines: StoredLine[] = [];
    const paise = (s: string) => Math.round(Number(s) * 100);
    let sum = 0;
    const ledgerTag = asArray(v["ALLLEDGERENTRIES.LIST"]).length
      ? "ALLLEDGERENTRIES.LIST"
      : "LEDGERENTRIES.LIST";
    for (const e of asArray(v[ledgerTag]).filter(isNode)) {
      const ledger = t(e, "LEDGERNAME");
      if (!this.knownLedgers.has(ledger)) return { error: `Ledger '${ledger}' does not exist!` };
      const amount = t(e, "AMOUNT");
      sum += paise(amount);
      lines.push({
        ledger,
        amount,
        deemedPositive: t(e, "ISDEEMEDPOSITIVE") === "Yes",
        isParty: t(e, "ISPARTYLEDGER") === "Yes",
      });
    }
    const items: StoredItemLine[] = [];
    for (const e of asArray(v["ALLINVENTORYENTRIES.LIST"]).filter(isNode)) {
      const item = t(e, "STOCKITEMNAME");
      if (!this.knownItems.has(item)) return { error: `Stock Item '${item}' does not exist!` };
      const batch = asArray(e["BATCHALLOCATIONS.LIST"]).find(isNode);
      const godown = batch ? t(batch, "GODOWNNAME") : "";
      if (!this.knownGodowns.has(godown)) return { error: `Godown '${godown}' does not exist!` };
      const alloc = asArray(e["ACCOUNTINGALLOCATIONS.LIST"]).find(isNode);
      const ledger = alloc ? t(alloc, "LEDGERNAME") : "";
      if (!this.knownLedgers.has(ledger)) return { error: `Ledger '${ledger}' does not exist!` };
      const amount = t(e, "AMOUNT");
      if (alloc && paise(t(alloc, "AMOUNT")) !== paise(amount))
        return { error: "Allocation totals do not match!" };
      sum += paise(amount);
      items.push({
        item,
        deemedPositive: t(e, "ISDEEMEDPOSITIVE") === "Yes",
        rate: t(e, "RATE"),
        discount: t(e, "DISCOUNT"),
        amount,
        actualQty: t(e, "ACTUALQTY"),
        billedQty: t(e, "BILLEDQTY"),
        godown,
        ledger,
        orderNo: batch ? t(batch, "ORDERNO") : "",
      });
    }
    if (lines.length + items.length < 2 || sum !== 0) return { error: "Voucher totals do not match!" };
    if (fault === "tamperAmount") {
      const shift = (s: string, d: number) => (Number(s) + d).toFixed(2);
      lines[0]!.amount = shift(lines[0]!.amount, lines[0]!.amount.startsWith("-") ? -1 : 1);
      if (lines[1]) lines[1].amount = shift(lines[1].amount, lines[1].amount.startsWith("-") ? -1 : 1);
    }
    if (fault === "tamperRate" && items[0])
      items[0].rate = items[0].rate.replace(/^[\d.]+/, (r) => (Number(r) + 1).toFixed(2));
    return {
      date: t(v, "DATE"),
      type,
      reference: t(v, "REFERENCE"),
      referenceDate: t(v, "REFERENCEDATE"),
      narration: t(v, "NARRATION"),
      party: t(v, "PARTYLEDGERNAME"),
      lines,
      ledgerTag,
      items,
    };
  }

  private createLedger(l: XmlNode): { masterId: number } | { error: string } {
    const nameList = l["NAME.LIST"];
    const name = (isNode(nameList) ? t(nameList, "NAME") : "") || (attrOf(l, "NAME") ?? "").trim();
    if (!name) return { error: "Ledger has no name" };
    if (this.knownLedgers.has(name)) return { error: `Ledger '${name}' already exists!` };
    const parent = t(l, "PARENT");
    if (!this.knownGroups.has(parent)) return { error: `Group '${parent}' does not exist!` };
    const mailing = asArray(l["LEDMAILINGDETAILS.LIST"]).find(isNode);
    const gst = asArray(l["LEDGSTREGDETAILS.LIST"]).find(isNode);
    this.knownLedgers.add(name);
    const masterId = ++this.masterId;
    this.ledgers.push({
      name,
      parent,
      state: mailing ? t(mailing, "STATE") : "",
      gstin: gst ? t(gst, "GSTIN") : "",
      registrationType: gst ? t(gst, "GSTREGISTRATIONTYPE") : "",
      alterId: masterId,
    });
    return { masterId };
  }

  /** Alter a ledger created here: a new dated GST (and address) entry becomes the latest. */
  private alterLedger(l: XmlNode): { masterId: number } | { error: string } {
    const nameList = l["NAME.LIST"];
    const name = (attrOf(l, "NAME") ?? "").trim() || (isNode(nameList) ? t(nameList, "NAME") : "");
    const stored = this.ledgers.find((x) => x.name === name);
    if (!stored) return { error: `Ledger '${name}' does not exist!` };
    const mailing = asArray(l["LEDMAILINGDETAILS.LIST"]).find(isNode);
    const gst = asArray(l["LEDGSTREGDETAILS.LIST"]).find(isNode);
    if (mailing && t(mailing, "STATE")) stored.state = t(mailing, "STATE");
    if (gst) {
      stored.gstin = t(gst, "GSTIN");
      stored.registrationType = t(gst, "GSTREGISTRATIONTYPE");
    }
    stored.alterId = ++this.masterId;
    return { masterId: this.masterId };
  }

  /** Extra <VOUCHER> elements for a voucher export: same date range and marker as Tally would apply. */
  voucherXml(request: string): string {
    const range = (tag: string): string | null => {
      const m = new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`).exec(request);
      if (!m) return null;
      try {
        return fromTallyDate(m[1]!);
      } catch {
        return null;
      }
    };
    const from = range("SVFROMDATE");
    const to = range("SVTODATE");
    const marker = /CONTAINS (?:&amp;quot;|&quot;|")([A-Za-z0-9-]+)/.exec(request)?.[1];
    return this.vouchers
      .filter((v) => {
        const d = fromTallyDate(v.date);
        if (from && d < from) return false;
        if (to && d > to) return false;
        return !marker || v.reference.includes(marker) || v.narration.includes(marker);
      })
      .map(
        (v) =>
          `<VOUCHER REMOTEID="${v.guid}" VCHTYPE="${escapeXml(v.type)}">` +
          `<DATE TYPE="Date">${v.date}</DATE><GUID>${v.guid}</GUID><ALTERID>${v.alterId}</ALTERID><MASTERID>${v.masterId}</MASTERID>` +
          `<VOUCHERTYPENAME>${escapeXml(v.type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${v.number}</VOUCHERNUMBER>` +
          `<REFERENCE>${escapeXml(v.reference)}</REFERENCE>` +
          (v.referenceDate ? `<REFERENCEDATE TYPE="Date">${v.referenceDate}</REFERENCEDATE>` : "") +
          `<NARRATION>${escapeXml(v.narration)}</NARRATION>` +
          `<PARTYLEDGERNAME>${escapeXml(v.party)}</PARTYLEDGERNAME><ISOPTIONAL>No</ISOPTIONAL><ISCANCELLED>${v.cancelled ? "Yes" : "No"}</ISCANCELLED>` +
          v.lines
            .map(
              (l) =>
                `<${v.ledgerTag}><LEDGERNAME>${escapeXml(l.ledger)}</LEDGERNAME>` +
                `<ISDEEMEDPOSITIVE>${l.deemedPositive ? "Yes" : "No"}</ISDEEMEDPOSITIVE>` +
                `<ISPARTYLEDGER>${l.isParty ? "Yes" : "No"}</ISPARTYLEDGER><AMOUNT>${l.amount}</AMOUNT></${v.ledgerTag}>`,
            )
            .join("") +
          v.items
            .map(
              (i) =>
                `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${escapeXml(i.item)}</STOCKITEMNAME>` +
                `<ISDEEMEDPOSITIVE>${i.deemedPositive ? "Yes" : "No"}</ISDEEMEDPOSITIVE>` +
                `<RATE>${escapeXml(i.rate)}</RATE>${i.discount ? `<DISCOUNT>${i.discount}</DISCOUNT>` : ""}` +
                `<AMOUNT>${i.amount}</AMOUNT><ACTUALQTY> ${escapeXml(i.actualQty)}</ACTUALQTY><BILLEDQTY> ${escapeXml(i.billedQty)}</BILLEDQTY>` +
                `<BATCHALLOCATIONS.LIST><GODOWNNAME>${escapeXml(i.godown)}</GODOWNNAME><BATCHNAME>Primary Batch</BATCHNAME>` +
                (i.orderNo ? `<ORDERNO>${escapeXml(i.orderNo)}</ORDERNO>` : "") +
                `<AMOUNT>${i.amount}</AMOUNT></BATCHALLOCATIONS.LIST>` +
                `<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>${escapeXml(i.ledger)}</LEDGERNAME>` +
                `<AMOUNT>${i.amount}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`,
            )
            .join("") +
          `</VOUCHER>`,
      )
      .join("");
  }

  /** Extra <LEDGER> elements for a ledger export. */
  ledgerXml(): string {
    return this.ledgers
      .map(
        (l) =>
          `<LEDGER NAME="${escapeXml(l.name)}" RESERVEDNAME=""><PARENT>${escapeXml(l.parent)}</PARENT>` +
          `<LEDSTATENAME>${escapeXml(l.state)}</LEDSTATENAME><ISBILLWISEON>Yes</ISBILLWISEON><CLOSINGBALANCE></CLOSINGBALANCE>` +
          `<ALTERID>${l.alterId}</ALTERID>` +
          `<LEDGSTREGDETAILS.LIST><APPLICABLEFROM>20260401</APPLICABLEFROM>` +
          `<GSTREGISTRATIONTYPE>${escapeXml(l.registrationType)}</GSTREGISTRATIONTYPE>` +
          (l.gstin ? `<GSTIN>${l.gstin}</GSTIN>` : "") +
          `</LEDGSTREGDETAILS.LIST>` +
          `</LEDGER>`,
      )
      .join("");
  }
}

/** TallyPrime-style import result. */
function result(r: {
  created?: number;
  altered?: number;
  deleted?: number;
  cancelled?: number;
  errors?: number;
  lastVch?: string;
  lastMid?: string;
  lineError?: string;
}): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DATA><IMPORTRESULT>` +
    `<CREATED>${r.created ?? 0}</CREATED><ALTERED>${r.altered ?? 0}</ALTERED><DELETED>${r.deleted ?? 0}</DELETED>` +
    `<LASTVCHID>${r.lastVch ?? 0}</LASTVCHID><LASTMID>${r.lastMid ?? 0}</LASTMID>` +
    `<COMBINED>0</COMBINED><IGNORED>0</IGNORED><ERRORS>${r.errors ?? 0}</ERRORS><CANCELLED>${r.cancelled ?? 0}</CANCELLED>` +
    `</IMPORTRESULT>${r.lineError ? `<LINEERROR>${escapeXml(r.lineError)}</LINEERROR>` : ""}</DATA></BODY></ENVELOPE>`
  );
}

/** Put extra elements inside a collection response (or build one). */
export function withExtra(response: string | null, extra: string): string {
  if (!extra) return response ?? emptyCollection();
  const base = response ?? emptyCollection();
  const i = base.lastIndexOf("</COLLECTION>");
  return i < 0 ? base : base.slice(0, i) + extra + base.slice(i);
}

const emptyCollection = (): string =>
  `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>`;

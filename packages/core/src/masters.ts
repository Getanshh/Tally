/**
 * The masters a write is checked against, read fresh from Tally by the agent, and what we can
 * work out from them (which ledgers are banks, parties, …; which base type a voucher type has).
 */

export interface LedgerMaster {
  name: string;
  /** Immediate parent group, exactly as in Tally. */
  group: string;
  gstin: string | null;
  state: string | null;
  /** GST registration type as Tally writes it ("Regular", "Composition", "Unregistered", …). */
  gstRegistrationType?: string | null;
  /** Bill-wise details on (debtors/creditors usually). Null when Tally didn't say. */
  billWise: boolean | null;
  /** Party's price level (D2), if any. */
  priceLevel?: string | null;
  /** Tax ledgers: e.g. "GST". */
  taxType?: string | null;
  /** GST tax ledgers: "Central Tax", "State Tax", "Integrated Tax". */
  gstDutyHead?: string | null;
}

export interface GroupMaster {
  name: string;
  parent: string | null;
  /** Tally's built-in name for a predefined group, even if the company renamed it. */
  reservedName: string | null;
}

export interface VoucherTypeMaster {
  name: string;
  parent: string | null;
  reservedName: string | null;
  active: boolean;
}

export interface MasterSnapshot {
  company: string;
  /** Books start (ISO). Entries before it are refused. */
  booksFrom: string | null;
  ledgers: readonly LedgerMaster[];
  groups: readonly GroupMaster[];
  voucherTypes: readonly VoucherTypeMaster[];
}

/** What a ledger is, from its group chain. */
export type LedgerNature =
  "debtor" | "creditor" | "bank" | "bankOD" | "cash" | "tax" | "sales" | "purchase" | "other";

/** Tally's predefined groups that decide a ledger's nature. VERIFY-ON-TALLY (W3). */
const NATURE_BY_GROUP: Readonly<Record<string, LedgerNature>> = {
  "sundry debtors": "debtor",
  "sundry creditors": "creditor",
  "bank accounts": "bank",
  "bank od a/c": "bankOD",
  "bank occ a/c": "bankOD",
  "cash-in-hand": "cash",
  "duties & taxes": "tax",
  "sales accounts": "sales",
  "purchase accounts": "purchase",
};

export const isCashOrBank = (n: LedgerNature): boolean => n === "bank" || n === "bankOD" || n === "cash";
export const isParty = (n: LedgerNature): boolean => n === "debtor" || n === "creditor";

/** Base voucher types (Tally's predefined ones). VERIFY-ON-TALLY (W4). */
export const BASE_VOUCHER_TYPES = [
  "Receipt",
  "Payment",
  "Contra",
  "Journal",
  "Sales",
  "Purchase",
  "Credit Note",
  "Debit Note",
  "Sales Order",
  "Purchase Order",
  "Delivery Note",
  "Receipt Note",
  "Rejections In",
  "Rejections Out",
  "Stock Journal",
  "Physical Stock",
  "Manufacturing Journal",
  "Memorandum",
  "Reversing Journal",
  "Material In",
  "Material Out",
  "Job Work In Order",
  "Job Work Out Order",
  "Attendance",
  "Payroll",
] as const;

export class Masters {
  private readonly ledgerMap: Map<string, LedgerMaster>;
  private readonly groupMap: Map<string, GroupMaster>;
  private readonly typeMap: Map<string, VoucherTypeMaster>;

  constructor(readonly snapshot: MasterSnapshot) {
    this.ledgerMap = new Map(snapshot.ledgers.map((l) => [l.name, l]));
    this.groupMap = new Map(snapshot.groups.map((g) => [g.name, g]));
    this.typeMap = new Map(snapshot.voucherTypes.map((t) => [t.name, t]));
  }

  ledger(name: string): LedgerMaster | undefined {
    return this.ledgerMap.get(name);
  }
  group(name: string): GroupMaster | undefined {
    return this.groupMap.get(name);
  }
  voucherType(name: string): VoucherTypeMaster | undefined {
    return this.typeMap.get(name);
  }
  get ledgerNames(): string[] {
    return [...this.ledgerMap.keys()];
  }
  get groupNames(): string[] {
    return [...this.groupMap.keys()];
  }
  get voucherTypeNames(): string[] {
    return [...this.typeMap.keys()];
  }

  /** Nature of a group, walking up its parents (guards against loops). */
  groupNature(groupName: string): LedgerNature {
    let current: string | null = groupName;
    for (let i = 0; current && i < 20; i++) {
      const g = this.groupMap.get(current);
      const key = (g?.reservedName || current).toLowerCase();
      const nature = NATURE_BY_GROUP[key] ?? NATURE_BY_GROUP[current.toLowerCase()];
      if (nature) return nature;
      if (!g || !g.parent || g.parent === current) return "other";
      current = g.parent;
    }
    return "other";
  }

  ledgerNature(ledgerName: string): LedgerNature {
    const l = this.ledgerMap.get(ledgerName);
    return l ? this.groupNature(l.group) : "other";
  }

  /** Predefined type a voucher type is based on, e.g. "Receipt" for "Receipt - HDFC". */
  baseVoucherType(typeName: string): string | null {
    let current: string | null = typeName;
    for (let i = 0; current && i < 20; i++) {
      const t = this.typeMap.get(current);
      for (const candidate of [t?.reservedName, current]) {
        const base = BASE_VOUCHER_TYPES.find((b) => b.toLowerCase() === candidate?.toLowerCase());
        if (base) return base;
      }
      if (!t || !t.parent || t.parent === current) return null;
      current = t.parent;
    }
    return null;
  }
}

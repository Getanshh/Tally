/**
 * New party ledgers (D24): created directly, but refused when a party with the same or a very
 * similar name, or the same GSTIN, already exists. Never created as a side effect (rule 3).
 */
import type { PartyProposal } from "@tally-bridge/protocol";
import type { Checked, Issue } from "./check";
import { checkGstin, canonicalState } from "./gstin";
import { isParty, type Masters } from "./masters";
import { candidates, looksLikeSameParty, norm } from "./names";

export interface NewParty {
  kind: "party";
  company: string;
  name: string;
  group: string;
  nature: "debtor" | "creditor";
  gstin: string | null;
  registrationType: "Regular" | "Composition" | "Unregistered" | "Consumer";
  state: string;
  country: "India";
  address: string[];
  pincode: string | null;
  billWise: true;
  /** Date the GST and address details apply from (ISO): the books start. */
  applicableFrom: string;
}

/** GST details apply from 1 Jul 2017 at the earliest. */
const GST_START = "2017-07-01";

export function checkNewParty(p: PartyProposal, m: Masters): Checked<NewParty> {
  const issues: Issue[] = [];
  const warnings: string[] = [];

  const name = p.name.replace(/\s+/g, " ").trim();

  /* group */
  const group = m.group(p.group);
  let nature: "debtor" | "creditor" | null = null;
  if (!group) {
    issues.push({
      field: "group",
      message: `There is no group named exactly "${p.group}".`,
      candidates: candidates(
        m.groupNames.filter((g) => isParty(m.groupNature(g))),
        p.group,
      ),
    });
  } else {
    const n = m.groupNature(group.name);
    if (n === "debtor" || n === "creditor") nature = n;
    else
      issues.push({
        field: "group",
        message: `"${group.name}" isn't under Sundry Debtors or Sundry Creditors; only parties can be created here.`,
      });
  }

  /* GSTIN and state */
  let gstin: string | null = null;
  let state: string | null = null;
  if (p.gstin) {
    const g = checkGstin(p.gstin);
    if (!g.ok) issues.push({ field: "gstin", message: g.message });
    else {
      gstin = g.gstin;
      state = g.state;
    }
  }
  if (p.state) {
    const s = canonicalState(p.state);
    if (!s)
      issues.push({ field: "state", message: `"${p.state}" isn't an Indian state or union territory.` });
    else if (state && s !== state)
      issues.push({ field: "state", message: `The GSTIN is from ${state}, but the state given is ${s}.` });
    else state = s;
  }
  if (!state && !issues.some((i) => i.field === "gstin" || i.field === "state")) {
    issues.push({
      field: "state",
      message: "Say which state the party is in (it decides CGST + SGST or IGST), or give their GSTIN.",
    });
  }
  const registrationType = p.gstRegistrationType ?? (gstin ? "Regular" : "Unregistered");
  if ((registrationType === "Regular" || registrationType === "Composition") && !gstin) {
    issues.push({
      field: "gstin",
      message: `A ${registrationType} GST registration needs the party's GSTIN.`,
    });
  }
  if ((registrationType === "Unregistered" || registrationType === "Consumer") && gstin) {
    issues.push({
      field: "gstRegistrationType",
      message: `A party with a GSTIN can't be ${registrationType}.`,
    });
  }

  /* duplicates: same or similar name anywhere in the ledgers, or the same GSTIN */
  const same = m.snapshot.ledgers.filter((l) => norm(l.name) === norm(name));
  const similar = m.snapshot.ledgers.filter((l) => !same.includes(l) && looksLikeSameParty(l.name, name));
  const sameGstin = gstin ? m.snapshot.ledgers.filter((l) => l.gstin?.toUpperCase() === gstin) : [];
  if (same.length)
    issues.push({
      field: "name",
      message: `A ledger named "${same[0]!.name}" already exists.`,
      candidates: same.map((l) => l.name),
    });
  else if (similar.length)
    issues.push({
      field: "name",
      message: `A party with a very similar name already exists, so a new one wasn't created.`,
      candidates: similar.slice(0, 5).map((l) => l.name),
    });
  if (sameGstin.length)
    issues.push({
      field: "gstin",
      message: `GSTIN ${gstin} already belongs to ${sameGstin.map((l) => l.name).join(", ")}.`,
      candidates: sameGstin.map((l) => l.name),
    });

  if (issues.length) return { ok: false, issues, warnings };
  const booksFrom = m.snapshot.booksFrom ?? GST_START;
  return {
    ok: true,
    warnings,
    value: {
      kind: "party",
      company: m.snapshot.company,
      name,
      group: group!.name,
      nature: nature!,
      gstin,
      registrationType,
      state: state!,
      country: "India",
      address: p.address ?? [],
      pincode: p.pincode ?? null,
      billWise: true,
      applicableFrom: booksFrom < GST_START ? GST_START : booksFrom,
    },
  };
}

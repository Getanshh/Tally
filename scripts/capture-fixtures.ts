/**
 * Record real Tally XML responses from the TEST company so the mock server and tests can
 * replay them. READ-ONLY: every request goes through TallyReadClient, which refuses to send
 * anything other than an Export envelope.
 *
 * Run ON THE TALLY SERVER (or a LAN PC that can reach port 9000), with the TEST company open:
 *
 *   pnpm capture-fixtures --company "BAIJAY INTERNATIONAL PRIVATE LIMITED TEST" --from 2025-04-01 --to 2026-03-06
 *
 * Options:
 *   --company   exact Tally company name (required). Must contain "TEST" unless
 *               --i-confirm-this-is-a-test-copy is also passed.
 *   --from/--to date range for vouchers & reports (default: the last 31 days)
 *   --host/--port  Tally address (default: TALLY_HOST/TALLY_PORT env or 127.0.0.1:9000)
 *   --timeout   per-request timeout in ms (default 120000 — some reports are slow)
 *   --out       output directory (default ./captured-fixtures/<timestamp>)
 *   --probe-dates YYYY-MM-DD  try each date style (DATE_STYLES) with a ONE-DAY Day Book and
 *               report which one Tally honours; captures nothing else
 *   --date-style  date style for this run (default: DEFAULT_DATE_STYLE)
 *   --examples  pick a few REAL vouchers of every voucher type (plus optional/cancelled ones)
 *               from a light scan of --from..--to, on as few days as possible, then fetch only
 *               those days (one Day Book each) and keep only the chosen vouchers.
 *               --per-type N (default 2), --max-days N (default 20)
 *   --voucher-index  LIGHT list of vouchers (date, type, number, reference) for --from..--to in
 *               --chunk parts; with --samples-only Tally returns only SAMPLE vouchers. Prints the
 *               SAMPLE vouchers found and the --sample-days list to capture them in full
 *   --sample-days YYYY-MM-DD,YYYY-MM-DD,…  capture the Day Book for just these days and KEEP ONLY
 *               the SAMPLE vouchers from each (everything else that day is discarded)
 *   --educational  Tally is in Educational mode: it only accepts the 1st, 2nd or 31st as
 *               "current date". Sends the 1st of the month as current date, and fetches other
 *               days through a one-day voucher collection instead of the Day Book
 *   --samples-only  fetch only vouchers whose Reference/Narration contains "SAMPLE"
 *   --chunk     month (default) or week: size of each voucher / Day Book request
 *   --min-free  stop before a request if free memory is below this % (default 25)
 *   --pause     ms to wait between requests so Tally can free memory (default 1500)
 *   --only      comma-separated subset of capture names; "vouchers" or "report-day-book"
 *               selects all their monthly parts (e.g. vouchers-2025-04)
 *
 * Vouchers and the Day Book are requested ONE MONTH AT A TIME (vouchers-2025-04, …): asking
 * Tally for a whole year in one request can run the PC out of memory.
 *
 * Output is in mock-tally fixture format. It is .gitignored on purpose: review it for
 * anything you don't want in the repo before copying it into apps/mock-tally/fixtures/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freemem, totalmem } from "node:os";
import { parseArgs } from "node:util";
import { monthRanges, weekRanges } from "./lib/month-ranges";
import { describeDates, voucherDates } from "./lib/voucher-dates";
import { keepMarkedVouchers, keepVouchersByKey } from "./lib/keep-marked";
import { pickExamples } from "./lib/examples";
import { indexRows, isMarked, isoFromYmd } from "./lib/index-rows";
import {
  DATE_STYLES,
  DEFAULT_DATE_STYLE,
  REPORTS,
  type DateStyle,
  TallyReadClient,
  TallyResponseError,
  TallyTimeoutError,
  TallyUnreachableError,
  buildExportEnvelope,
  connectionConfigFromEnv,
  type ExportRequest,
  requestCatalog,
  toTallyDate,
} from "@tally-bridge/tally-client";

// pnpm may forward a literal "--" separator; drop it.
const argv = process.argv.slice(2).filter((a, i) => !(i === 0 && a === "--"));
const { values } = parseArgs({
  args: argv,
  options: {
    company: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    host: { type: "string" },
    port: { type: "string" },
    timeout: { type: "string", default: "120000" },
    out: { type: "string" },
    only: { type: "string" },
    "i-confirm-this-is-a-test-copy": { type: "boolean", default: false },
    "samples-only": { type: "boolean", default: false },
    "probe-dates": { type: "string" },
    "sample-days": { type: "string" },
    "voucher-index": { type: "boolean", default: false },
    examples: { type: "boolean", default: false },
    educational: { type: "boolean", default: false },
    "per-type": { type: "string", default: "2" },
    "max-days": { type: "string", default: "20" },
    "date-style": { type: "string" },
    chunk: { type: "string", default: "month" },
    pause: { type: "string", default: "1500" },
    "min-free": { type: "string", default: "25" },
  },
});

function fail(msg: string): never {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

const company = values.company?.trim();
if (!company) fail('--company "<exact TEST company name>" is required.');
if (!/test/i.test(company) && !values["i-confirm-this-is-a-test-copy"]) {
  fail(
    `"${company}" does not look like a test company (no "TEST" in the name).\n` +
      "  Fixtures must be captured from a TEST COPY of the company, never the live one.\n" +
      "  If this really is a test copy, re-run with --i-confirm-this-is-a-test-copy.",
  );
}

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
const to = values.to ?? isoDay(new Date());
const from = values.from ?? isoDay(new Date(Date.now() - 31 * 86_400_000));
toTallyDate(from);
toTallyDate(to);

const baseCwd = process.env.INIT_CWD ?? process.cwd();
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = resolve(baseCwd, values.out ?? join("captured-fixtures", stamp));

const env = connectionConfigFromEnv();
const config = {
  ...env,
  host: values.host ?? env.host,
  port: values.port ? Number(values.port) : env.port,
  timeoutMs: Number(values.timeout),
  readRetries: 0,
};
const client = new TallyReadClient(config);

interface Capture {
  name: string;
  request: ExportRequest;
  notes: string;
}

if (values.chunk !== "month" && values.chunk !== "week") fail(`--chunk must be "month" or "week"`);
const months = values.chunk === "week" ? weekRanges(from, to) : monthRanges(from, to);
const dateStyle = (values["date-style"] ?? DEFAULT_DATE_STYLE) as DateStyle;
if (!(DATE_STYLES as readonly string[]).includes(dateStyle))
  fail(`--date-style must be one of ${DATE_STYLES.join(", ")}`);
const pauseMs = Number(values.pause);
/** Educational mode: current date must be the 1st, 2nd or 31st, so use the 1st of the month. */
const cur = (iso: string | undefined): string | undefined =>
  values.educational && iso ? `${iso.slice(0, 8)}01` : undefined;
const dayBookCanServe = (iso: string): boolean =>
  !values.educational || ["01", "02", "31"].includes(iso.slice(8, 10));
const minFreePct = Number(values["min-free"]);
const freePct = (): number => Math.round((freemem() / totalmem()) * 100);
const marker = values["samples-only"] ? "SAMPLE" : undefined;

const reportCaptures: Capture[] = Object.entries(REPORTS).flatMap(([key, report]): Capture[] => {
  const name = `report-${key.toLowerCase().replace(/_/g, "-")}`;
  if (key === "DAY_BOOK") {
    return months.map((mo) => ({
      name: `${name}-${mo.label}`,
      request: requestCatalog.report(company, report, mo.from, mo.to, dateStyle, cur(mo.from)),
      notes: `Built-in report "${report}" for ${mo.from}..${mo.to}. VERIFY-ON-TALLY: report ID and output shape.`,
    }));
  }
  const pointInTime = key === "BALANCE_SHEET" || key === "STOCK_SUMMARY" || key.startsWith("BILLS_");
  return [
    {
      name,
      request: pointInTime
        ? requestCatalog.report(company, report, undefined, to, dateStyle, cur(to))
        : requestCatalog.report(company, report, from, to, dateStyle, cur(from)),
      notes: `Built-in report "${report}" (TYPE=Data). VERIFY-ON-TALLY: report ID and output shape.`,
    },
  ];
});

const captures: Capture[] = [
  {
    name: "company-details",
    request: requestCatalog.companyDetails(company),
    notes: "State, GSTIN, feature flags (batches, godowns, price levels), lock date.",
  },
  {
    name: "ledgers",
    request: requestCatalog.ledgers(company),
    notes: "All ledgers with group, GSTIN, state, price level.",
  },
  {
    name: "groups",
    request: requestCatalog.groups(company),
    notes: "Account groups (to resolve Sundry Debtors/Creditors sub-groups).",
  },
  {
    name: "stock-items",
    request: requestCatalog.stockItems(company),
    notes: "Items with units, HSN/GST details, standard rates, price lists, batch flags.",
  },
  {
    name: "stock-groups",
    request: requestCatalog.stockGroups(company),
    notes: "Stock groups (GST/HSN may be set at group level).",
  },
  { name: "units", request: requestCatalog.units(company), notes: "Simple and compound units." },
  { name: "godowns", request: requestCatalog.godowns(company), notes: "Godowns/locations." },
  {
    name: "voucher-types",
    request: requestCatalog.voucherTypes(company),
    notes: "Our exact voucher type names and their parents.",
  },
  ...months.map((mo) => ({
    name: `vouchers-${mo.label}`,
    request: requestCatalog.vouchers(company, mo.from, mo.to, {
      dateStyle,
      currentDate: cur(mo.from),
      ...(marker ? { marker } : {}),
    }),
    notes: `${marker ? `Only vouchers marked ${marker}` : "All vouchers"} ${mo.from}..${mo.to}: sign conventions, optional flag, GST lines, batch allocations.`,
  })),
  ...reportCaptures,
];

const only = values.only
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const matches = (name: string, pattern: string): boolean =>
  name === pattern || name.startsWith(`${pattern}-`);
const selected = only ? captures.filter((c) => only.some((o) => matches(c.name, o))) : captures;
const unknown = only?.filter((o) => !captures.some((c) => matches(c.name, o))) ?? [];
if (unknown.length) {
  fail(`Unknown --only names: ${unknown.join(", ")}. Available: ${captures.map((c) => c.name).join(", ")}`);
}

function writeFixture(name: string, meta: Record<string, unknown>, response: string, request?: string): void {
  writeFileSync(join(outDir, `${name}.meta.json`), JSON.stringify(meta, null, 2) + "\n", "utf8");
  writeFileSync(join(outDir, `${name}.response.xml`), response, "utf8");
  if (request !== undefined) writeFileSync(join(outDir, `${name}.request.xml`), request, "utf8");
}

console.log(`Tally:   ${client.url}`);
console.log(`Company: ${company}`);
console.log(
  `Range:   ${from} .. ${to} (vouchers and Day Book in ${months.length} ${values.chunk === "week" ? "weekly" : "monthly"} parts${marker ? ", SAMPLE vouchers only" : ""})`,
);
console.log(`Output:  ${outDir}`);
console.log(`Memory:  ${freePct()}% free now; the run stops if it drops below ${minFreePct}%\n`);

// 1. Health: banner + loaded companies. Refuse to continue if the company isn't loaded.
const health = await client.health();
if (!health.reachable) fail(health.error ?? "Tally is not reachable.");
const loaded = health.companies.map((c) => c.name);
if (!loaded.includes(company)) {
  fail(
    `Company "${company}" is not loaded in Tally. Loaded companies: ${loaded.join(", ") || "(none)"}.\n  Names must match exactly.`,
  );
}
mkdirSync(outDir, { recursive: true });

const capturedAt = new Date().toISOString();
const banner = await client.serverBanner();
writeFixture(
  "banner",
  {
    name: "banner",
    method: "GET",
    encoding: banner.encoding === "utf-16le" ? "utf-16le" : "utf-8",
    synthetic: false,
    capturedAt,
    tallyBanner: health.serverBanner,
  },
  banner.text,
);

if (values["probe-dates"]) {
  const day = values["probe-dates"];
  toTallyDate(day);
  console.log(`Probing date styles with a one-day Day Book for ${day}:\n`);
  const lines: string[] = [
    `# Date-style probe for ${day}`,
    ``,
    `| Style | Result | Honoured? |`,
    `|---|---|---|`,
  ];
  const want = toTallyDate(day);
  for (const style of DATE_STYLES) {
    if (freePct() < minFreePct) {
      console.log(`✖ Stopping: only ${freePct()}% memory free.`);
      break;
    }
    const req = requestCatalog.report(company, REPORTS.DAY_BOOK, day, day, style);
    const xml = buildExportEnvelope(req);
    process.stdout.write(`• ${style.padEnd(20)} `);
    try {
      const res = await client.exportRaw(xml);
      const counts = voucherDates(res.raw);
      const honoured = counts.size > 0 && [...counts.keys()].every((k) => k === want);
      const verdict = counts.size === 0 ? "no vouchers (try a day that has some)" : honoured ? "YES" : "no";
      writeFixture(
        `probe-${style}`,
        {
          name: `probe-${style}`,
          synthetic: false,
          capturedAt: new Date().toISOString(),
          notes: `Date-style probe: ${style} for ${day}`,
        },
        res.raw,
        xml,
      );
      console.log(`${describeDates(counts)} → honoured: ${verdict}`);
      lines.push(`| ${style} | ${describeDates(counts)} | ${verdict} |`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`FAILED: ${msg}`);
      lines.push(`| ${style} | FAILED: ${msg.replace(/\|/g, "/")} | |`);
      if (err instanceof TallyUnreachableError || err instanceof TallyTimeoutError) break;
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  writeFileSync(join(outDir, "SUMMARY.md"), lines.join("\n") + "\n", "utf8");
  console.log(`\nDone. See ${join(outDir, "SUMMARY.md")}`);
  process.exit(0);
}

if (values.examples) {
  const perType = Number(values["per-type"]);
  const maxDays = Number(values["max-days"]);
  console.log(
    `Step 1/2: light scan of ${from}..${to} in ${months.length} part(s) to choose examples (nothing saved)\n`,
  );
  const rows: ReturnType<typeof indexRows> = [];
  for (const mo of months) {
    if (freePct() < minFreePct) fail(`Stopping: only ${freePct()}% memory free.`);
    process.stdout.write(`• ${mo.label.padEnd(14)} `);
    try {
      const res = await client.exportRaw(
        buildExportEnvelope(
          requestCatalog.voucherIndex(company, mo.from, mo.to, { dateStyle, currentDate: cur(mo.from) }),
        ),
      );
      const got = indexRows(res.raw).filter(
        (r) => r.date >= toTallyDate(mo.from) && r.date <= toTallyDate(mo.to),
      );
      rows.push(...got);
      console.log(`${got.length} vouchers, ${res.durationMs} ms`);
    } catch (err) {
      fail(`Scan failed for ${mo.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  const types = new Set(rows.map((r) => r.type));
  const picks = pickExamples(rows, perType, maxDays);
  const covered = new Set(picks.flatMap((p) => [...p.keep].map((k) => k.split("|")[0])));
  console.log(
    `\n${rows.length} vouchers of ${types.size} types; chose ${picks.reduce((n, p) => n + p.keep.size, 0)} examples on ${picks.length} day(s), covering ${covered.size}/${types.size} types.`,
  );
  const lines: string[] = [
    `# Example vouchers ${from}..${to}`,
    ``,
    `${rows.length} vouchers scanned, ${types.size} voucher types.`,
    ``,
    `| Day | Kept | Expected | Examples |`,
    `|---|---|---|---|`,
  ];
  console.log(
    `\nStep 2/2: fetching ${picks.length} day(s), one Day Book each, keeping only the chosen vouchers\n`,
  );
  let stopped = "";
  for (const p of picks) {
    const day = isoFromYmd(p.date);
    if (freePct() < minFreePct) {
      stopped = `Stopped before ${day}: only ${freePct()}% memory free.`;
      break;
    }
    process.stdout.write(`• ${day}   `);
    const req = requestCatalog.report(company, REPORTS.DAY_BOOK, day, day, dateStyle);
    const xml = buildExportEnvelope(req);
    try {
      let kept = { xml: "", kept: 0, dropped: 0 };
      let source = "Day Book";
      let usedXml = xml;
      let dayBookOk = false;
      if (dayBookCanServe(day)) {
        const res = await client.exportRaw(xml);
        const dates = voucherDates(res.raw);
        // Tally may silently return ANOTHER day (seen on Educational mode): only trust it if
        // every voucher is dated the day we asked for.
        dayBookOk = dates.size > 0 && [...dates.keys()].every((k) => k === p.date);
        if (dayBookOk) kept = keepVouchersByKey(res.raw, p.keep);
        else process.stdout.write(`Day Book returned ${describeDates(dates)} → `);
      }
      if (!dayBookOk) {
        // One-day full voucher collection (dates are honoured for collections).
        process.stdout.write(`voucher list for that day… `);
        usedXml = buildExportEnvelope(
          requestCatalog.vouchers(company, day, day, { dateStyle, currentDate: cur(day) }),
        );
        const vres = await client.exportRaw(usedXml);
        kept = keepVouchersByKey(vres.raw, p.keep);
        source = "voucher collection";
      }
      const name = `example-day-${day}`;
      writeFixture(
        name,
        {
          name,
          synthetic: false,
          capturedAt: new Date().toISOString(),
          notes: `${source} ${day}, filtered to ${kept.kept} chosen example vouchers: ${p.why.join("; ")}`,
        },
        kept.xml,
        usedXml,
      );
      console.log(`kept ${kept.kept}/${p.keep.size} (${kept.dropped} others discarded) via ${source}`);
      lines.push(`| ${day} | ${kept.kept} | ${p.keep.size} | ${p.why.join("; ").replace(/\|/g, "/")} |`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`FAILED: ${msg}`);
      lines.push(`| ${day} | FAILED: ${msg.replace(/\|/g, "/")} | ${p.keep.size} | |`);
      if (err instanceof TallyUnreachableError || err instanceof TallyTimeoutError) {
        stopped = `Tally stopped responding on ${day}.`;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  const missing = [...types].filter((t) => !covered.has(t));
  if (missing.length) lines.push(``, `Types with no example within ${maxDays} days: ${missing.join(", ")}`);
  if (stopped) lines.push(``, `## Stopped early`, stopped);
  writeFileSync(join(outDir, "SUMMARY.md"), lines.join("\n") + "\n", "utf8");
  if (stopped) console.log(`\n✖ ${stopped}`);
  console.log(`\nDone. See ${join(outDir, "SUMMARY.md")}`);
  process.exit(stopped ? 2 : 0);
}

if (values["voucher-index"]) {
  console.log(
    `Light voucher list, ${months.length} part(s)${marker ? ", SAMPLE vouchers only" : ""} (style ${dateStyle}):\n`,
  );
  const found: { date: string; type: string; number: string; reference: string }[] = [];
  const lines: string[] = [
    `# Voucher index ${from}..${to}`,
    ``,
    `| Part | Vouchers | SAMPLE found |`,
    `|---|---|---|`,
  ];
  let total = 0;
  let stopped = "";
  for (const mo of months) {
    if (freePct() < minFreePct) {
      stopped = `Stopped before ${mo.label}: only ${freePct()}% memory free.`;
      break;
    }
    const req = requestCatalog.voucherIndex(company, mo.from, mo.to, {
      dateStyle,
      currentDate: cur(mo.from),
      ...(marker ? { marker } : {}),
    });
    const xml = buildExportEnvelope(req);
    process.stdout.write(`• ${mo.label.padEnd(14)} `);
    try {
      const res = await client.exportRaw(xml);
      const rows = indexRows(res.raw);
      const outside = rows.filter((r) => r.date < toTallyDate(mo.from) || r.date > toTallyDate(mo.to)).length;
      const hits = rows.filter((r) => isMarked(r, "SAMPLE"));
      found.push(
        ...hits.map((r) => ({
          date: r.date,
          type: r.type,
          number: r.number,
          reference: r.reference || r.narration.slice(0, 40),
        })),
      );
      total += rows.length;
      const name = `voucher-index-${mo.label}`;
      // Only SAMPLE rows are saved when --samples-only; otherwise the light list is saved as-is.
      writeFixture(
        name,
        {
          name,
          synthetic: false,
          capturedAt: new Date().toISOString(),
          notes: `Light voucher index ${mo.from}..${mo.to}${marker ? " (SAMPLE only)" : ""}`,
        },
        res.raw,
        xml,
      );
      const warn = outside ? `  ⚠ ${outside} outside the requested dates` : "";
      console.log(`${rows.length} vouchers, ${hits.length} SAMPLE, ${res.durationMs} ms${warn}`);
      lines.push(`| ${mo.label} | ${rows.length} | ${hits.length}${warn} |`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`FAILED: ${msg}`);
      lines.push(`| ${mo.label} | FAILED: ${msg.replace(/\|/g, "/")} | |`);
      if (err instanceof TallyUnreachableError || err instanceof TallyTimeoutError) {
        stopped = `Tally stopped responding during ${mo.label}.`;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  const seen = new Set<string>();
  const unique = found.filter((f) => {
    const k = `${f.date}|${f.type}|${f.number}|${f.reference}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  found.length = 0;
  found.push(...unique);
  found.sort((a, b) => (a.date + a.reference).localeCompare(b.date + b.reference));
  const days = [...new Set(found.map((f) => isoFromYmd(f.date)))];
  lines.push(
    ``,
    `Total vouchers listed: ${total}`,
    ``,
    `## SAMPLE vouchers found (${found.length})`,
    ``,
    `| Date | Type | No. | Reference |`,
    `|---|---|---|---|`,
  );
  for (const f of found) lines.push(`| ${isoFromYmd(f.date)} | ${f.type} | ${f.number} | ${f.reference} |`);
  if (days.length) lines.push(``, `Capture them in full with:`, ``, `--sample-days ${days.join(",")}`);
  if (stopped) lines.push(``, `## Stopped early`, stopped);
  writeFileSync(join(outDir, "SUMMARY.md"), lines.join("\n") + "\n", "utf8");
  console.log(
    `\nListed ${total} vouchers; found ${found.length} SAMPLE voucher(s) on ${days.length} day(s).`,
  );
  for (const f of found)
    console.log(`  ${isoFromYmd(f.date)}  ${f.type.padEnd(24)} ${f.number.padEnd(8)} ${f.reference}`);
  if (days.length) console.log(`\nNext, capture them in full with:\n  --sample-days ${days.join(",")}`);
  if (stopped) console.log(`\n✖ ${stopped}`);
  console.log(`\nSee ${join(outDir, "SUMMARY.md")}`);
  process.exit(stopped ? 2 : 0);
}

if (values["sample-days"]) {
  const days = values["sample-days"]
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
  for (const d of days) toTallyDate(d);
  console.log(
    `Capturing SAMPLE vouchers from ${days.length} day(s), one Day Book per day (style ${dateStyle}):\n`,
  );
  const lines: string[] = [
    `# SAMPLE vouchers by day`,
    ``,
    `| Day | Tally returned | SAMPLE kept | Note |`,
    `|---|---|---|---|`,
  ];
  for (const day of days) {
    if (freePct() < minFreePct) {
      console.log(`✖ Stopping: only ${freePct()}% memory free.`);
      lines.push(``, `Stopped early: low memory before ${day}.`);
      break;
    }
    const req = requestCatalog.report(company, REPORTS.DAY_BOOK, day, day, dateStyle);
    const xml = buildExportEnvelope(req);
    process.stdout.write(`• ${day}   `);
    try {
      const res = await client.exportRaw(xml);
      const counts = voucherDates(res.raw);
      const want = toTallyDate(day);
      const wrongDay = counts.size > 0 && ![...counts.keys()].every((k) => k === want);
      const kept = keepMarkedVouchers(res.raw, "SAMPLE");
      const name = `sample-day-${day}`;
      const vars = req.staticVariables ?? {};
      const text = (v: (typeof vars)[string] | undefined) => (typeof v === "string" ? v : v?.value);
      writeFixture(
        name,
        {
          name,
          match: {
            tallyRequest: "Export",
            type: req.type,
            id: req.id,
            company,
            fromDate: text(vars.SVFROMDATE),
            toDate: text(vars.SVTODATE),
          },
          synthetic: false,
          capturedAt: new Date().toISOString(),
          notes: `Day Book ${day}, filtered to SAMPLE vouchers (${kept.kept} kept, ${kept.dropped} others discarded)`,
        },
        kept.xml,
        xml,
      );
      const note = wrongDay ? `WRONG DAY: Tally sent ${describeDates(counts)}` : "";
      console.log(`${describeDates(counts)} → kept ${kept.kept} SAMPLE${note ? `  ⚠ ${note}` : ""}`);
      lines.push(`| ${day} | ${describeDates(counts)} | ${kept.kept} | ${note} |`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`FAILED: ${msg}`);
      lines.push(`| ${day} | FAILED: ${msg.replace(/\|/g, "/")} | | |`);
      if (err instanceof TallyUnreachableError || err instanceof TallyTimeoutError) break;
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  writeFileSync(join(outDir, "SUMMARY.md"), lines.join("\n") + "\n", "utf8");
  console.log(`\nDone. See ${join(outDir, "SUMMARY.md")}`);
  process.exit(0);
}

const summary: string[] = [
  `# Capture summary`,
  ``,
  `- Captured at: ${capturedAt}`,
  `- Tally: ${health.serverBanner ?? "?"} (version: ${health.version ?? "not exposed"})`,
  `- Company: ${company}`,
  `- Range: ${from} .. ${to}`,
  ``,
  `| Fixture | Result | Encoding | Bytes | ms |`,
  `|---|---|---|---|---|`,
];

// The companies collection uses health()'s own request so it replays exactly.
const allCaptures: Capture[] = [
  { name: "companies", request: requestCatalog.loadedCompanies(), notes: "Loaded companies (health check)." },
  ...selected,
];

let stoppedEarly: string | null = null;
let first = true;
for (const cap of allCaptures) {
  if (!first && pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  first = false;
  if (freePct() < minFreePct) {
    stoppedEarly = `Stopped before "${cap.name}": only ${freePct()}% of memory is free (limit ${minFreePct}%). Close other programs, or restart Tally to free its memory, then re-run with --only for the remaining items.`;
    break;
  }
  process.stdout.write(`• ${cap.name.padEnd(28)} `);
  let xml: string;
  try {
    xml = buildExportEnvelope(cap.request);
  } catch (err) {
    console.log(`SKIPPED (${String(err)})`);
    continue;
  }
  const vars = cap.request.staticVariables ?? {};
  const match = {
    tallyRequest: "Export",
    type: cap.request.type,
    id: cap.request.id,
    ...(cap.request.company ? { company: cap.request.company } : {}),
    ...(vars.SVFROMDATE ? { fromDate: vars.SVFROMDATE } : {}),
    ...(vars.SVTODATE ? { toDate: vars.SVTODATE } : {}),
  };
  const started = Date.now();
  try {
    const res = await client.exportRaw(xml);
    const ms = Date.now() - started;
    writeFixture(
      cap.name,
      {
        name: cap.name,
        match,
        encoding: res.encoding === "utf-16le" ? "utf-16le" : "utf-8",
        synthetic: false,
        capturedAt,
        tallyBanner: health.serverBanner,
        notes: cap.notes,
      },
      res.raw,
      xml,
    );
    console.log(`ok   ${res.raw.length} chars, ${ms} ms`);
    summary.push(`| ${cap.name} | ok | ${res.encoding} | ${res.raw.length} | ${ms} |`);
  } catch (err) {
    const ms = Date.now() - started;
    if (err instanceof TallyResponseError) {
      // Tally answered with an error: keep it — error fixtures are valuable too.
      writeFixture(
        cap.name,
        {
          name: cap.name,
          match,
          synthetic: false,
          capturedAt,
          tallyBanner: health.serverBanner,
          notes: `TALLY ERROR: ${err.message}. ${cap.notes}`,
        },
        err.rawResponse,
        xml,
      );
      console.log(`TALLY ERROR (saved): ${err.message}`);
      summary.push(`| ${cap.name} | Tally error: ${err.message.replace(/\|/g, "/")} | | | ${ms} |`);
    } else {
      console.log(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
      if (err instanceof TallyUnreachableError || err instanceof TallyTimeoutError) {
        const after = await client.health();
        if (!after.reachable) {
          summary.push(`| ${cap.name} | FAILED: ${err.message.replace(/\|/g, "/")} | | | ${ms} |`);
          stoppedEarly = `Tally stopped responding during "${cap.name}" (it may have crashed or run out of memory). Restart Tally, open the TEST company, and re-run with --only for the remaining items, or with --chunk week.`;
          break;
        }
      }
      summary.push(
        `| ${cap.name} | FAILED: ${(err instanceof Error ? err.message : String(err)).replace(/\|/g, "/")} | | | ${ms} |`,
      );
    }
  }
}

summary.push(
  ``,
  `## Before sharing`,
  `These files contain data from the test company (party names, GSTINs, amounts).`,
  `Review them before committing or sending. Nothing in this folder was written to Tally.`,
);
if (stoppedEarly) summary.push(``, `## Stopped early`, stoppedEarly);
writeFileSync(join(outDir, "SUMMARY.md"), summary.join("\n") + "\n", "utf8");
if (stoppedEarly) {
  console.log(`\n✖ ${stoppedEarly}\n  Everything captured so far is saved in ${outDir}`);
  process.exitCode = 2;
} else {
  console.log(`\nDone. See ${join(outDir, "SUMMARY.md")}`);
}

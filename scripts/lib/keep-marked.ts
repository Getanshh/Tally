/**
 * Keep only the vouchers whose Reference or Narration contains `marker` (e.g. "SAMPLE")
 * in a Day Book export, dropping every other voucher. Tally sends one VOUCHER per
 * TALLYMESSAGE; the envelope around them is kept as-is so the file still parses and
 * replays. Used so a capture of "the day SAMPLE-07 was entered" doesn't also carry the
 * company's other few hundred vouchers for that day.
 */
export interface KeepResult {
  xml: string;
  kept: number;
  dropped: number;
}

export function keepMarkedVouchers(xml: string, marker: string): KeepResult {
  const block = /<TALLYMESSAGE\b[^>]*>[\s\S]*?<\/TALLYMESSAGE>/g;
  const esc = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const marked = new RegExp(`<(REFERENCE|NARRATION)\\b[^>]*>[^<]*${esc}`, "i");
  let first = -1;
  let lastEnd = -1;
  const keptBlocks: string[] = [];
  let dropped = 0;
  for (let m = block.exec(xml); m; m = block.exec(xml)) {
    if (first < 0) first = m.index;
    lastEnd = m.index + m[0].length;
    const isVoucher = /<VOUCHER\b/.test(m[0]);
    if (!isVoucher || marked.test(m[0])) keptBlocks.push(m[0]);
    else dropped++;
  }
  if (first < 0) return { xml, kept: 0, dropped: 0 };
  const kept = keptBlocks.filter((b) => /<VOUCHER\b/.test(b)).length;
  return { xml: xml.slice(0, first) + keptBlocks.join("\n") + xml.slice(lastEnd), kept, dropped };
}

/**
 * Keep only the vouchers whose "type|number" is in `keys` (see voucherKey in examples.ts),
 * dropping every other voucher in the export.
 */
export function keepVouchersByKey(xml: string, keys: ReadonlySet<string>): KeepResult {
  // Day Book exports wrap each voucher in TALLYMESSAGE; collection exports list bare VOUCHERs.
  const block = /<TALLYMESSAGE\b/.test(xml)
    ? /<TALLYMESSAGE\b[^>]*>[\s\S]*?<\/TALLYMESSAGE>/g
    : /<VOUCHER\b[^>]*>[\s\S]*?<\/VOUCHER>/g;
  const field = (b: string, tag: string): string =>
    (new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`).exec(b)?.[1] ?? "").trim();
  let first = -1;
  let lastEnd = -1;
  const keptBlocks: string[] = [];
  let kept = 0;
  let dropped = 0;
  for (let m = block.exec(xml); m; m = block.exec(xml)) {
    if (first < 0) first = m.index;
    lastEnd = m.index + m[0].length;
    if (!/<VOUCHER\b/.test(m[0])) {
      keptBlocks.push(m[0]);
      continue;
    }
    if (keys.has(`${field(m[0], "VOUCHERTYPENAME")}|${field(m[0], "VOUCHERNUMBER")}`)) {
      keptBlocks.push(m[0]);
      kept++;
    } else dropped++;
  }
  if (first < 0) return { xml, kept: 0, dropped: 0 };
  return { xml: xml.slice(0, first) + keptBlocks.join("\n") + xml.slice(lastEnd), kept, dropped };
}

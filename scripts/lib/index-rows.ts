/** Rows from a light voucher-index export (one <VOUCHER> per voucher, identity fields only). */
export interface IndexRow {
  date: string;
  type: string;
  number: string;
  reference: string;
  narration: string;
  optional: boolean;
  cancelled: boolean;
}

const field = (body: string, tag: string): string => {
  const m = new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`).exec(body);
  return (m?.[1] ?? "").trim();
};

export function indexRows(xml: string): IndexRow[] {
  const rows: IndexRow[] = [];
  const re = /<VOUCHER\b[^>]*>([\s\S]*?)<\/VOUCHER>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const b = m[1]!;
    rows.push({
      date: field(b, "DATE"),
      type: field(b, "VOUCHERTYPENAME"),
      number: field(b, "VOUCHERNUMBER"),
      reference: field(b, "REFERENCE"),
      narration: field(b, "NARRATION"),
      optional: field(b, "ISOPTIONAL").toLowerCase() === "yes",
      cancelled: field(b, "ISCANCELLED").toLowerCase() === "yes",
    });
  }
  return rows;
}

export function isMarked(row: IndexRow, marker: string): boolean {
  const m = marker.toUpperCase();
  return row.reference.toUpperCase().includes(m) || row.narration.toUpperCase().includes(m);
}

/** "20250402" → "2025-04-02" */
export const isoFromYmd = (ymd: string): string => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;

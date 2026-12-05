/**
 * GSTIN checks and Indian states. State names are written the way Tally lists them.
 * VERIFY-ON-TALLY (W6): exact spelling of every state name in TallyPrime 6's list.
 */

export const STATES_BY_CODE: Readonly<Record<string, string>> = {
  "01": "Jammu & Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra & Nagar Haveli and Daman & Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman & Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
};

const ALIASES: Readonly<Record<string, string>> = {
  "jammu and kashmir": "Jammu & Kashmir",
  "j&k": "Jammu & Kashmir",
  orissa: "Odisha",
  pondicherry: "Puducherry",
  "new delhi": "Delhi",
  "andaman and nicobar islands": "Andaman & Nicobar Islands",
  "dadra and nagar haveli and daman and diu": "Dadra & Nagar Haveli and Daman & Diu",
  "daman and diu": "Dadra & Nagar Haveli and Daman & Diu",
  "dadra and nagar haveli": "Dadra & Nagar Haveli and Daman & Diu",
  up: "Uttar Pradesh",
  mp: "Madhya Pradesh",
};

/** The Tally spelling of a state, or null if it isn't an Indian state or union territory. */
export function canonicalState(input: string): string | null {
  const q = input.toLowerCase().replace(/\s+/g, " ").trim();
  for (const s of Object.values(STATES_BY_CODE)) if (s.toLowerCase() === q) return s;
  return ALIASES[q] ?? null;
}

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The 15th character of a GSTIN, computed from the first 14 (GSTN's published method). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(first14[i]!);
    if (v < 0) throw new Error(`Invalid GSTIN character "${first14[i]}"`);
    const product = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}

export type GstinCheck =
  { ok: true; gstin: string; stateCode: string; state: string; pan: string } | { ok: false; message: string };

export function checkGstin(raw: string): GstinCheck {
  const gstin = raw.trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
    return {
      ok: false,
      message: `"${raw}" isn't a valid GSTIN: it should be 2 digits (state), the 10-character PAN, then 3 more characters.`,
    };
  }
  const stateCode = gstin.slice(0, 2);
  const state = STATES_BY_CODE[stateCode];
  if (!state)
    return { ok: false, message: `GSTIN ${gstin} starts with ${stateCode}, which isn't a state code.` };
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin[14]) {
    return {
      ok: false,
      message: `GSTIN ${gstin} fails its check digit: there is probably a typing mistake.`,
    };
  }
  return { ok: true, gstin, stateCode, state, pan: gstin.slice(2, 12) };
}

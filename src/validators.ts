import { repairLinks } from "./upgrade";
import { parse } from "csv-parse/sync";
import type {
  CheckFinding,
  EntityMatchGrade,
  ExtractedDocumentFields,
  InsurancePolicyEvidence,
  TaxIdType,
  VerificationSlotSpec,
} from "./types";

const GSTIN_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const VALID_INDIAN_STATE_CODES = new Set([
  "01", "02", "03", "04", "05", "06", "07", "08", "09", "10",
  "11", "12", "13", "14", "15", "16", "17", "18", "19", "20",
  "21", "22", "23", "24", "25", "26", "27", "28", "29", "30",
  "31", "32", "33", "34", "35", "36", "37", "38", "97", "99",
]);

const VALID_EIN_PREFIXES = new Set([
  "01", "02", "03", "04", "05", "06",
  "10", "11", "12", "13", "14", "15", "16",
  "20", "21", "22", "23", "24", "25", "26", "27",
  "30", "31", "32", "33", "34", "35", "36", "37", "38", "39",
  "40", "41", "42", "43", "44", "45", "46", "47", "48",
  "50", "51", "52", "53", "54", "55", "56", "57", "58", "59",
  "60", "61", "62", "63", "64", "65", "66", "67", "68",
  "71", "72", "73", "74", "75", "76", "77",
  "80", "81", "82", "83", "84", "85", "86", "87", "88",
  "90", "91", "92", "93", "94", "95", "98", "99",
]);

const IBAN_COUNTRY_LENGTHS: Record<string, number> = {
  AE: 23, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22,
  DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GI: 23, GR: 27,
  HR: 21, HU: 28, IE: 22, IL: 23, IS: 26, IT: 27, LI: 21, LT: 20,
  LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25,
  RO: 24, SA: 24, SE: 24, SI: 19, SK: 24, TR: 26,
};

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const SHORT_MONTH_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export const TAX_ID_FORMATS: Record<TaxIdType, RegExp> = {
  GSTIN: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
  PAN: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
  EIN: /^[0-9]{9}$/,
  VAT: /^[A-Z]{2}[A-Z0-9]{6,12}$/,
  IBAN: /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/,
};

export interface TaxIdValidationResult {
  valid: boolean;
  type: TaxIdType;
  normalized: string;
  reason: string;
}

/**
 * Indian Permanent Account Number (PAN)
 * Structure: AAA[ABCFGHLJPTK]A9999A
 */
export function validatePAN(raw: string): TaxIdValidationResult {
  const normalized = raw.trim().toUpperCase().replace(/[\s\-\u2010-\u2015]/g, "");
  if (!TAX_ID_FORMATS.PAN.test(normalized)) {
    return {
      valid: false,
      type: "PAN",
      normalized,
      reason: "Indian PAN must be 10 characters in format AAAAA9999A (e.g. AABCU9603R).",
    };
  }
  const holderType = normalized[3]!;
  if (!"ABCFGHLJPTK".includes(holderType)) {
    return {
      valid: false,
      type: "PAN",
      normalized,
      reason: `Indian PAN 4th character '${holderType}' is not a valid taxpayer status code (expected P, C, H, F, A, T, B, L, J, G, or K).`,
    };
  }
  if (normalized.slice(5, 9) === "0000") {
    return {
      valid: false,
      type: "PAN",
      normalized,
      reason: "Indian PAN serial digits cannot be 0000.",
    };
  }
  return {
    valid: true,
    type: "PAN",
    normalized,
    reason: `Valid Indian PAN (${holderType === "C" ? "Company" : holderType === "F" ? "Firm/LLP" : holderType === "P" ? "Individual" : "Registered Entity"}).`,
  };
}

export function computeGstinCheckChar(first14: string): string {
  const upper = first14.toUpperCase();
  if (upper.length !== 14) {
    throw new Error("GSTIN check digit requires exactly 14 leading characters.");
  }
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = GSTIN_CHARSET.indexOf(upper[i]!);
    if (codePoint < 0) {
      throw new Error(`Invalid alphanumeric character '${upper[i]}' in GSTIN.`);
    }
    const factor = i % 2 === 0 ? 1 : 2;
    const product = factor * codePoint;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const checkIndex = (36 - (sum % 36)) % 36;
  return GSTIN_CHARSET[checkIndex]!;
}

export function normalizeGSTIN(raw: string): string {
  const compact = raw.replace(/[\s\-\u00ad\u200b-\u200d\u2010-\u2015\u2060]/g, "");
  // Only fold ASCII letters so Unicode lookalikes cannot become valid ID characters.
  return /[^\x00-\x7f]/.test(compact) ? compact : compact.toUpperCase();
}

/**
 * Indian GSTIN (15 characters) with official Mod-36 weighted checksum verification.
 */
export function validateGSTIN(raw: string): TaxIdValidationResult {
  const normalized = normalizeGSTIN(raw);
  if (!TAX_ID_FORMATS.GSTIN.test(normalized)) {
    return {
      valid: false,
      type: "GSTIN",
      normalized,
      reason:
        "Indian GSTIN must be 15 characters matching SS + 10-char PAN + EntityCode + Z + CheckDigit (e.g. 27AABCU9603R1ZN).",
    };
  }
  const stateCode = normalized.slice(0, 2);
  if (!VALID_INDIAN_STATE_CODES.has(stateCode)) {
    return {
      valid: false,
      type: "GSTIN",
      normalized,
      reason: `GSTIN state prefix '${stateCode}' is not a valid Indian GST state/UT code (expected 01–38, 97, or 99; e.g. 27AABCU9603R1ZN).`,
    };
  }
  const embeddedPan = validatePAN(normalized.slice(2, 12));
  if (!embeddedPan.valid) {
    return {
      valid: false,
      type: "GSTIN",
      normalized,
      reason: `Embedded PAN inside GSTIN failed validation: ${embeddedPan.reason}`,
    };
  }
  const expectedCheck = computeGstinCheckChar(normalized.slice(0, 14));
  const actualCheck = normalized[14]!;
  if (actualCheck !== expectedCheck) {
    return {
      valid: false,
      type: "GSTIN",
      normalized,
      reason: `GSTIN Mod-36 checksum mismatch: expected trailing check character '${expectedCheck}' but found '${actualCheck}' (15-char format e.g. 27AABCU9603R1ZN).`,
    };
  }
  return {
    valid: true,
    type: "GSTIN",
    normalized,
    reason: `Valid 15-character Indian GSTIN (State ${stateCode}, Mod-36 checksum '${actualCheck}' verified).`,
  };
}

/**
 * US Employer Identification Number (EIN): XX-XXXXXXX with IRS campus prefix check.
 */
export function validateEIN(raw: string): TaxIdValidationResult {
  const digits = raw.trim().replace(/[\s\-\u2010-\u2015]/g, "");
  if (!TAX_ID_FORMATS.EIN.test(digits)) {
    return {
      valid: false,
      type: "EIN",
      normalized: raw.trim(),
      reason: "US EIN must contain exactly 9 digits (format XX-XXXXXXX, e.g. 12-3456789).",
    };
  }
  const prefix = digits.slice(0, 2);
  const serial = digits.slice(2);
  const normalized = `${prefix}-${serial}`;
  if (!VALID_EIN_PREFIXES.has(prefix)) {
    return {
      valid: false,
      type: "EIN",
      normalized,
      reason: `US EIN prefix '${prefix}' is not an assigned IRS campus prefix.`,
    };
  }
  if (serial === "0000000") {
    return {
      valid: false,
      type: "EIN",
      normalized,
      reason: "US EIN serial suffix cannot be all zeros.",
    };
  }
  return {
    valid: true,
    type: "EIN",
    normalized,
    reason: `Valid US IRS EIN (${normalized}).`,
  };
}

/**
 * EU / UK VAT Registration Number with country format + Mod-97/Luhn checksums where applicable.
 */
export function validateVAT(raw: string): TaxIdValidationResult {
  const normalized = raw.trim().toUpperCase().replace(/[\s.\-\u2010-\u2015]/g, "");
  if (!TAX_ID_FORMATS.VAT.test(normalized)) {
    return {
      valid: false,
      type: "VAT",
      normalized,
      reason: "VAT number must start with a 2-letter country prefix followed by 6–12 characters (e.g. DE123456789).",
    };
  }
  const cc = normalized.slice(0, 2);
  const body = normalized.slice(2);

  const countryPatterns: Record<string, RegExp> = {
    AT: /^U[0-9]{8}$/,
    BE: /^[01][0-9]{9}$/,
    DE: /^[0-9]{9}$/,
    DK: /^[0-9]{8}$/,
    ES: /^[A-Z0-9][0-9]{7}[A-Z0-9]$/,
    FI: /^[0-9]{8}$/,
    FR: /^[A-HJ-NP-Z0-9]{2}[0-9]{9}$/,
    GB: /^([0-9]{9}|[0-9]{12}|GD[0-9]{3}|HA[0-9]{3})$/,
    IE: /^[0-9]{7}[A-W][A-I]?$/,
    IT: /^[0-9]{11}$/,
    LU: /^[0-9]{8}$/,
    NL: /^[0-9]{9}B[0-9]{2}$/,
    PL: /^[0-9]{10}$/,
    PT: /^[0-9]{9}$/,
    SE: /^[0-9]{12}$/,
    XI: /^([0-9]{9}|[0-9]{12})$/,
  };

  const pattern = countryPatterns[cc];
  if (!pattern) {
    return {
      valid: false,
      type: "VAT",
      normalized,
      reason: `Unsupported or unrecognized EU/UK VAT country code '${cc}'.`,
    };
  }
  if (!pattern.test(body)) {
    return {
      valid: false,
      type: "VAT",
      normalized,
      reason: `VAT body '${body}' does not match country '${cc}' structural format.`,
    };
  }

  // Country-specific mathematical checksums
  if (cc === "BE") {
    const base = Number.parseInt(body.slice(0, 8), 10);
    const check = Number.parseInt(body.slice(8, 10), 10);
    const expected = 97 - (base % 97);
    if (check !== expected) {
      return {
        valid: false,
        type: "VAT",
        normalized,
        reason: `Belgian VAT Mod-97 checksum failed: expected '${String(expected).padStart(2, "0")}' but got '${body.slice(8, 10)}'.`,
      };
    }
  } else if (cc === "FR" && /^[0-9]{2}$/.test(body.slice(0, 2))) {
    const key = Number.parseInt(body.slice(0, 2), 10);
    const siren = Number.parseInt(body.slice(2), 10);
    const expected = (12 + 3 * (siren % 97)) % 97;
    if (key !== expected) {
      return {
        valid: false,
        type: "VAT",
        normalized,
        reason: `French VAT Mod-97 SIREN key mismatch: expected '${String(expected).padStart(2, "0")}' but got '${body.slice(0, 2)}'.`,
      };
    }
  } else if (cc === "IT") {
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      const digit = Number.parseInt(body[i]!, 10);
      if (i % 2 === 0) {
        sum += digit;
      } else {
        const doubled = digit * 2;
        sum += doubled > 9 ? doubled - 9 : doubled;
      }
    }
    const expected = (10 - (sum % 10)) % 10;
    const actual = Number.parseInt(body[10]!, 10);
    if (actual !== expected) {
      return {
        valid: false,
        type: "VAT",
        normalized,
        reason: `Italian VAT Luhn check digit failed: expected '${expected}' but got '${actual}'.`,
      };
    }
  }

  return {
    valid: true,
    type: "VAT",
    normalized,
    reason: `Valid ${cc} VAT registration number (${normalized}).`,
  };
}

/**
 * ISO 13616 / ISO 7064 Mod-97-10 IBAN Checksum Validator.
 */
export function validateIBAN(raw: string): TaxIdValidationResult {
  const normalized = raw.trim().toUpperCase().replace(/[\s\-\u2010-\u2015]/g, "");
  if (!TAX_ID_FORMATS.IBAN.test(normalized)) {
    return {
      valid: false,
      type: "IBAN",
      normalized,
      reason:
        "IBAN must be 15–34 alphanumeric characters starting with 2 country letters and 2 check digits (e.g. DE89370400440532013000).",
    };
  }
  const cc = normalized.slice(0, 2);
  const expectedLen = IBAN_COUNTRY_LENGTHS[cc];
  if (expectedLen !== undefined && normalized.length !== expectedLen) {
    return {
      valid: false,
      type: "IBAN",
      normalized,
      reason: `IBAN for country '${cc}' must be ${expectedLen} characters long (found ${normalized.length}).`,
    };
  }
  const rearranged = normalized.slice(4) + normalized.slice(0, 4);
  let numericExpanded = "";
  for (let i = 0; i < rearranged.length; i++) {
    const ch = rearranged[i]!;
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) {
      numericExpanded += String(code - 55);
    } else {
      numericExpanded += ch;
    }
  }
  const remainder = BigInt(numericExpanded) % 97n;
  if (remainder !== 1n) {
    return {
      valid: false,
      type: "IBAN",
      normalized,
      reason: `IBAN ISO-7064 Mod-97 checksum failed (remainder ${remainder.toString()}, expected 1).`,
    };
  }
  return {
    valid: true,
    type: "IBAN",
    normalized,
    reason: `Valid ${cc} IBAN (${normalized}, Mod-97 checksum verified).`,
  };
}

export interface ExtractedTaxIdCandidate {
  raw: string;
  validation: TaxIdValidationResult;
}

/**
 * Scans free text for PAN, GSTIN, EIN, VAT, and IBAN candidates, returning both valid
 * matches and near-miss invalid checksum candidates so clients get pinpoint error guidance!
 */
export function extractAndValidateTaxIds(
  text: string,
  allowedTypes?: TaxIdType[],
): {
  validMatches: TaxIdValidationResult[];
  invalidCandidates: TaxIdValidationResult[];
} {
  const allowed = allowedTypes && allowedTypes.length > 0
    ? new Set<TaxIdType>(allowedTypes)
    : new Set<TaxIdType>(["GSTIN", "PAN", "EIN", "VAT", "IBAN"]);

  const validMatches: TaxIdValidationResult[] = [];
  const invalidCandidates: TaxIdValidationResult[] = [];
  const seen = new Set<string>();

  const recordResult = (res: TaxIdValidationResult) => {
    const key = `${res.type}:${res.normalized}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (res.valid) {
      validMatches.push(res);
    } else {
      invalidCandidates.push(res);
    }
  };

  // 1. GSTIN (15 chars: 2 digits + 5 letters + 4 digits + 1 letter + 1 alnum + Z + 1 alnum, including bad check digits)
  if (allowed.has("GSTIN")) {
    const gstinText = text.replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "");
    const labeledGstinRegex =
      /\bGSTIN\s*[:#-]?\s*([0-9]{2}[\s\-\u2010-\u2015]?[A-Z]{5}[\s\-\u2010-\u2015]?[0-9]{4}[\s\-\u2010-\u2015]?[A-Z][\s\-\u2010-\u2015]?[1-9A-Z][\s\-\u2010-\u2015]?Z[\s\-\u2010-\u2015]?[0-9A-Z])\b/gi;
    for (const match of gstinText.matchAll(labeledGstinRegex)) {
      recordResult(validateGSTIN(match[1]!));
    }
    const gstinRegex = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/gi;
    for (const match of gstinText.matchAll(gstinRegex)) {
      recordResult(validateGSTIN(match[1]!));
    }
  }

  // 2. PAN (10 chars: 5 letters + 4 digits + 1 letter, avoiding substrings inside 15-char GSTINs)
  if (allowed.has("PAN")) {
    const panRegex = /(?<![A-Z0-9])([A-Z]{5}[0-9]{4}[A-Z])(?![A-Z0-9])/gi;
    for (const match of text.matchAll(panRegex)) {
      recordResult(validatePAN(match[1]!));
    }
  }

  // 3. US EIN: explicit label or hyphenated XX-XXXXXXX (avoid matching YYYY-MM-DD dates)
  if (allowed.has("EIN")) {
    const labeledEinRegex = /\b(?:EIN|Employer\s+Identification(?:\s+Number)?|Tax\s*ID|FEIN)\s*[:#-]?\s*([0-9]{2}-[0-9]{7}|[0-9]{9})\b/gi;
    for (const match of text.matchAll(labeledEinRegex)) {
      recordResult(validateEIN(match[1]!));
    }
    const hyphenEinRegex = /(?<![0-9-])([0-9]{2}-[0-9]{7})(?![0-9-])/g;
    for (const match of text.matchAll(hyphenEinRegex)) {
      recordResult(validateEIN(match[1]!));
    }
  }

  // 4. IBAN: labeled IBAN or ISO country prefix + 2 digits + grouped/contiguous alnum
  if (allowed.has("IBAN")) {
    const labeledIbanRegex = /\bIBAN\s*[:#-]?\s*([A-Z]{2}[0-9]{2}(?:[\s-]?[A-Z0-9]{2,4}){3,8})/gi;
    for (const match of text.matchAll(labeledIbanRegex)) {
      recordResult(validateIBAN(match[1]!));
    }
    const bareIbanRegex = /\b([A-Z]{2}[0-9]{2}[A-Z0-9]{12,30})\b/g;
    for (const match of text.matchAll(bareIbanRegex)) {
      const candidate = match[1]!;
      if (IBAN_COUNTRY_LENGTHS[candidate.slice(0, 2)] !== undefined) {
        recordResult(validateIBAN(candidate));
      }
    }
  }

  // 5. EU/UK VAT: labeled VAT or known prefix + digits
  if (allowed.has("VAT")) {
    const labeledVatRegex = /\bVAT(?:\s*(?:ID|No|Number|Reg))?\s*[:#-]?\s*([A-Z]{2}[\s.-]?[A-Z0-9]{7,12})\b/gi;
    for (const match of text.matchAll(labeledVatRegex)) {
      recordResult(validateVAT(match[1]!));
    }
    const bareVatRegex = /\b((?:ATU|BE[01]|DE|DK|ES|FI|FR|GB|IE|IT|LU|NL|PL|PT|SE|XI)[A-Z0-9]{7,11})\b/g;
    for (const match of text.matchAll(bareVatRegex)) {
      const candidate = match[1]!;
      // Skip if already matched as an IBAN
      if (seen.has(`IBAN:${candidate}`)) continue;
      if (IBAN_COUNTRY_LENGTHS[candidate.slice(0, 2)] === candidate.length) continue;
      recordResult(validateVAT(candidate));
    }
  }

  return { validMatches, invalidCandidates };
}

/**
 * Month helpers (`YYYY-MM`)
 */
export function formatYearMonth(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

export function parseYearMonth(ym: string): { year: number; month: number } | null {
  const m = /^([0-9]{4})-(0[1-9]|1[0-2])$/.exec(ym.trim());
  if (!m) return null;
  return { year: Number.parseInt(m[1]!, 10), month: Number.parseInt(m[2]!, 10) };
}

export function humanizeYearMonth(ym: string): string {
  const parsed = parseYearMonth(ym);
  if (!parsed) return ym;
  return `${SHORT_MONTH_NAMES[parsed.month - 1]} ${parsed.year}`;
}

export function expandMonthRange(startYm: string, endYm: string): string[] {
  const start = parseYearMonth(startYm);
  const end = parseYearMonth(endYm);
  if (!start || !end) return [];
  const startTotal = start.year * 12 + (start.month - 1);
  const endTotal = end.year * 12 + (end.month - 1);
  if (endTotal < startTotal || endTotal - startTotal > 120) {
    return [];
  }
  const months: string[] = [];
  for (let idx = startTotal; idx <= endTotal; idx++) {
    const y = Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    months.push(formatYearMonth(y, m));
  }
  return months;
}

function normalizeTwoDigitYear(yearStr: string): number {
  const num = Number.parseInt(yearStr, 10);
  if (yearStr.length === 2) {
    return num >= 70 ? 1900 + num : 2000 + num;
  }
  return num;
}

/**
 * Extracts all covered statement months (`YYYY-MM`) from document text,
 * including explicit period ranges like "Apr 2026 – Jun 2026", "01 Apr 2026 to 30 Jun 2026",
 * "2026-04-01 through 2026-06-30", and individual month/transaction dates.
 */
export function extractCoveredMonths(text: string, csvUpload = false): string[] {
  return transactionMonths(text) ?? (csvUpload ? [] : extractPeriodMonths(text));
}

// In a transaction export only the date column establishes coverage. Supplier
// names and descriptions can mention unrelated months. Infer numeric order
// across the column, never from the locale of the Worker.
function transactionMonths(text: string): string[] | undefined {
  const dateColumn = /^(?:(?:payment|transaction|txn|posting|posted|booking|value)[ _])?date$/i;
  const lines = text.trimStart().split(/\r\n?|\n/);
  const delimiters = [",", ";", "\t"];
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i]!;
    const delimiter = delimiters.find(d => header.includes(d) && header.split(d).some(field =>
      dateColumn.test(field.trim().replace(/^"|"$/g, ""))));
    if (!delimiter) {
      // An unfamiliar table header must not turn descriptions into evidence.
      if (/[,;\t]/.test(header) && /(?:^|[,;\t]) *"?(?:description|memo|debit|credit|amount|reference)"? *(?:[,;\t]|$)/i.test(header)) return [];
      continue;
    }
    const preamble = lines.slice(0, i).filter(line => /^\s*statement\s+period\s*:/i.test(line));
    return parseTransactions(lines.slice(i).join("\n"), delimiter, dateColumn, preamble);
  }
}

function parseTransactions(text: string, delimiter: string, dateColumn: RegExp, preamble: string[]): string[] {
  let rows: string[][];
  try {
    rows = parse(text, { delimiter, skip_empty_lines: true, trim: true });
  } catch {
    // Never fall back to scanning unrelated fields in a malformed export.
    return [];
  }
  const index = rows[0]?.findIndex(field => dateColumn.test(field)) ?? -1;
  if (index < 0 || rows.length < 2) return [];
  if (preamble.length) return extractPeriodMonths(preamble.join("\n"));

  const months = new Set<string>();
  const ambiguous: [string, string][] = [];
  const orders = new Set<DateOrder>();
  for (const row of rows.slice(1)) {
    const value = row[index]!.trim();
    const uk = parseStatementDate(value, "dmy");
    const us = parseStatementDate(value, "mdy");
    if (uk && us && uk.ym !== us.ym) {
      ambiguous.push([uk.ym, us.ym]);
    } else if (uk || us) {
      if (!uk || !us) orders.add(uk ? "dmy" : "mdy");
      months.add((uk ?? us)!.ym);
    }
  }
  if (orders.size === 1) {
    for (const pair of ambiguous) months.add(pair[orders.has("dmy") ? 0 : 1]);
  }
  return [...months].sort();
}

function validDate(year: number, month: number, day: number) {
  return year >= 2000 && year <= 2099 && month >= 1 && month <= 12 &&
    day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

type DateOrder = "dmy" | "mdy";
function parseStatementDate(value: string, order: DateOrder, sharedYear?: number) {
  value = value.replace(/([a-z])\.(?=[ -])/gi, "$1")
    .replace(/^(\d{1,2})\.(\d{1,2})\.(20\d\d)$/, "$1/$2/$3");
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/.exec(value);
  const iso = /^(20\d\d)-(\d\d)(?:-(\d\d))?$/.exec(value);
  const period = /^(\d{1,2})\/(20\d\d)$/.exec(value);
  // In "Apr 01 – Jun 30, 2026", 01 is a day, not the year 2001.
  if (sharedYear && /^[a-z]+ +\d{1,2}$/i.test(value)) value += " " + sharedYear;
  let year, month, day;
  if (numeric) {
    year = +numeric[3]!;
    month = +numeric[order === "dmy" ? 2 : 1]!;
    day = +numeric[order === "dmy" ? 1 : 2]!;
  } else if (iso) {
    year = +iso[1]!;
    month = +iso[2]!;
    day = Number(iso[3] ?? 1);
  } else if (period) {
    year = +period[2]!;
    month = +period[1]!;
    day = 1;
  } else {
    const named = /^(?:(\d{1,2})[ -]+)?([a-z]+)(?:[ -]+(\d{1,2}),?)?[\s,/-]+(20\d\d|\d\d)$/i.exec(value);
    if (named && !(named[1] && named[3])) {
      year = normalizeTwoDigitYear(named[4]!);
      month = MONTH_NAME_MAP[named[2]!.toLowerCase()]!;
      day = Number(named[1] ?? named[3] ?? 1);
    } else if (sharedYear) {
      return parseStatementDate(value + " " + sharedYear, order);
    } else return;
  }
  if (validDate(year, month, day)) return { year, ym: formatYearMonth(year, month), day };
}

// Infer slash order only within a single explicit range. Never use the
// requested window to choose between two plausible interpretations.
function periodEvidence(start: string, end?: string) {
  const candidates = new Set<string>();
  for (const order of ["dmy", "mdy"] as const) {
    const last = parseStatementDate(end ?? start, order);
    if (!last) continue;
    const first = end ? parseStatementDate(start, order, last.year) : last;
    if (!first) continue;
    if (first.ym > last.ym || (first.ym === last.ym && first.day > last.day)) return [];
    candidates.add(first.ym + "/" + last.ym);
  }
  if (candidates.size !== 1) return [];
  const [from, to] = [...candidates][0]!.split("/");
  return expandMonthRange(from!, to!);
}

const monthName = "(?:" + Object.keys(MONTH_NAME_MAP).join("|") + ")";
const dateToken = [
  "20\\d\\d-\\d\\d(?:-\\d{2,}|(?!-\\d))",
  "\\d{1,2}/(?:\\d{1,2}/)?20\\d\\d",
  "(?:\\d{1,2}[ -]+)?" + monthName + "(?:[ -]+\\d{1,2},?)?[ ,/-]+20\\d\\d",
  monthName + "[-/]\\d\\d",
].join("|");
const separator = "\\s*(?:[-–—]|to|through|thru)\\s*";
const sharedStart = "(?:\\d{1,2} +)?" + monthName + "(?: +\\d{1,2})?";
const periodPattern = new RegExp(
  "\\b(" + dateToken + "|" + sharedStart + "(?=" + separator + "(?:\\d{1,2} +)?" + monthName + "))" +
  "(?:" + separator + "(" + dateToken + "))?\\b", "gi",
);

function extractPeriodMonths(text: string): string[] {
  const covered = new Set<string>();
  const normalized = text.replace(/[\u00a0\u202f\t]/g, " ")
    .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)\.(?=\s|[-–—])/gi, "$1")
    .replace(/\b(\d{1,2})\.(\d{1,2})\.(20\d\d)\b/g, "$1/$2/$3");
  // With a labelled period, also accept dated transaction rows, but
  // ignore incidental dates embedded in prose (issue date, due date).
  const headers = [...normalized.matchAll(/\bstatement\s+period\b\s*[:=-]?\s*(?:from\s+)?/gi)];
  const sources = headers.length
    ? headers.map(h => normalized.slice(h.index! + h[0].length, h.index! + h[0].length + 128))
    : [normalized];
  if (headers.length) {
    for (const line of normalized.split(/\r?\n/)) {
      // A bare continuation of a wrapped range is not a separate row.
      if (/^ *\d/.test(line) && /\d[.,]\d{2}\s*(?:CR|DR)?\s*$/i.test(line) &&
          !/\b(?:due|issued|expires)\b/i.test(line)) sources.push(line.trimStart());
    }
  }
  for (const [index, source] of sources.entries()) {
    for (const match of source.matchAll(periodPattern)) {
      if (headers.length && match.index !== 0) break;
      for (const ym of periodEvidence(match[1]!, match[2])) covered.add(ym);
      if (!headers.length) continue;
      // Only extend a labelled period with a list of bare months. Transaction
      // descriptions and trailing payment dates must never fill a gap.
      if (index < headers.length && !match[2]) {
        const rest = source.slice(match[0].length);
        const list = /^(?: *[,;] *(?:20\d\d-\d\d|\d{1,2}\/20\d\d))+(?= *(?:$|[\r\n]|statement\s+period\b))/i.exec(rest);
        if (list) {
          for (const item of list[0].split(/[,;]/).slice(1)) {
            for (const ym of periodEvidence(item.trim())) covered.add(ym);
          }
        }
      }
      break;
    }
  }
  return [...covered].sort();
}

/**
 * Formats an array of sorted missing `YYYY-MM` months into crisp contiguous ranges,
 * e.g. ["2026-07", "2026-08", "2026-09"] -> "Jul–Sep 2026 missing".
 */
export function summarizeMissingMonths(missingMonths: string[]): string | null {
  if (missingMonths.length === 0) return null;
  const sorted = [...new Set(missingMonths)].sort();
  const parsed = sorted
    .map((ym) => ({ ym, p: parseYearMonth(ym) }))
    .filter((item): item is { ym: string; p: { year: number; month: number } } => item.p !== null);

  if (parsed.length === 0) return null;

  const groups: Array<{ start: { year: number; month: number }; end: { year: number; month: number } }> = [];
  for (const item of parsed) {
    const prev = groups[groups.length - 1];
    if (!prev) {
      groups.push({ start: item.p, end: item.p });
      continue;
    }
    const prevIdx = prev.end.year * 12 + prev.end.month;
    const currIdx = item.p.year * 12 + item.p.month;
    if (currIdx === prevIdx + 1) {
      prev.end = item.p;
    } else {
      groups.push({ start: item.p, end: item.p });
    }
  }

  const parts = groups.map(({ start, end }) => {
    const sName = SHORT_MONTH_NAMES[start.month - 1]!;
    const eName = SHORT_MONTH_NAMES[end.month - 1]!;
    if (start.year === end.year && start.month === end.month) {
      return `${sName} ${start.year}`;
    }
    if (start.year === end.year) {
      return `${sName}–${eName} ${start.year}`;
    }
    return `${sName} ${start.year}–${eName} ${end.year}`;
  });

  if (parts.length === 1) {
    return `${parts[0]} missing`;
  }
  if (parts.length === 2) {
    return `${parts[0]} and ${parts[1]} missing`;
  }
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]} missing`;
}

export function summarizeCoveredMonths(coveredMonths: string[]): string {
  const summary = summarizeMissingMonths(coveredMonths);
  if (!summary) return "none";
  return summary.replace(/\s+missing$/, "");
}

export function verifyMonthCoverage(params: {
  requiredMonths: string[];
  coveredMonths: string[];
}): {
  passed: boolean;
  coveredRequired: string[];
  missingMonths: string[];
  missingSummary: string | null;
  finding: CheckFinding;
} {
  const coveredSet = new Set(params.coveredMonths);
  const coveredRequired = params.requiredMonths.filter((m) => coveredSet.has(m));
  const missingMonths = params.requiredMonths.filter((m) => !coveredSet.has(m));
  const missingSummary = summarizeMissingMonths(missingMonths);

  if (missingMonths.length === 0) {
    const rangeLabel = summarizeCoveredMonths(params.requiredMonths);
    return {
      passed: true,
      coveredRequired,
      missingMonths: [],
      missingSummary: null,
      finding: {
        check: "month_coverage",
        passed: true,
        summary: `All ${params.requiredMonths.length} required contiguous months verified (${rangeLabel}).`,
        details: {
          requiredMonths: params.requiredMonths,
          coveredMonths: coveredRequired,
          missingMonths: [],
        },
      },
    };
  }

  const verifiedLabel = coveredRequired.length > 0 ? summarizeCoveredMonths(coveredRequired) : "0 required months";
  return {
    passed: false,
    coveredRequired,
    missingMonths,
    missingSummary,
    finding: {
      check: "month_coverage",
      passed: false,
      summary: `Verified ${verifiedLabel} (${coveredRequired.length}/${params.requiredMonths.length} months), but ${missingSummary}.`,
      details: {
        requiredMonths: params.requiredMonths,
        coveredMonths: coveredRequired,
        missingMonths,
        missingSummary,
      },
    },
  };
}

// Ops stores this text. Never interpolate a summary, a filename or an identifier.
export function verificationDetail(check: CheckFinding): string {
  switch (check.check) {
    case "month_coverage": {
      const months = (values: string[] = []) =>
        values.filter(m => typeof m === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(m));
      const hint = check.repairHint;
      if (!hint) return "Upload statements for the missing months.";
      const detected = months(hint.detectedMonths);
      const covered = months(hint.coveredRequired);
      const priorOnly = covered.filter(m => !detected.includes(m));
      const missing = months(hint.missingMonths);
      const list = (values: string[]) => values.length > 12 ? values.length + " months" : values.join(",") || "none";
      return "Detected in file " + list(detected) + " / prior only " + list(priorOnly) +
        " / required " + list([...covered, ...missing].sort()) + " / missing " + list(missing);
    }
    case "min_pages": {
      const { estimatedPages, minPages, pageCountVerified } = check.details ?? {};
      const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 10000 ? n : "unknown";
      return "Pages detected " + (pageCountVerified === null ? "unverified" : count(estimatedPages)) +
        " / minimum " + count(minPages) + ". Upload all pages in a searchable PDF.";
    }
    case "signature": return "Signature missing. Upload the signed copy with the signature page or e-signature certificate.";
    case "tax_id_checksum": return check.details?.type
      ? "Identifier check failed. Check every character against the original and upload the corrected copy."
      : "No valid identifier found. Upload a readable copy showing the full identifier.";
    case "legibility": return "Text unreadable. Upload a searchable copy or paste the full text.";
    case "entity_name_match": return "Name could not be matched. Upload a copy showing the full legal name.";
    case "expiration_date": return "Coverage could not be verified. Upload a current policy showing the coverage and expiry date.";
  }
}

function addFailureDetails(checks: CheckFinding[]) {
  for (const check of checks) {
    if (check.passed) continue;
    check.detail = verificationDetail(check);
    check.repairHint ??= { ...repairLinks, recommendedAction: check.detail };
  }
}

/**
 * File legibility & page count checks.
 */
export function estimatePageCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  // Explicit "Page X of Y" marker
  let maxPage = 1;
  for (const m of trimmed.matchAll(/\bPage\s+([0-9]{1,3})\s+of\s+([0-9]{1,3})\b/gi)) {
    const total = Number.parseInt(m[2]!, 10);
    if (total > maxPage && total <= 500) maxPage = total;
  }
  const formFeeds = trimmed.split("\f").length;
  if (formFeeds > maxPage) maxPage = formFeeds;

  const pageHeaders = Array.from(trimmed.matchAll(/(?:^|\n)\s*(?:---\s*)?Page\s+([0-9]{1,3})(?:\s*---)?(?:\s|$)/gi));
  for (const h of pageHeaders) {
    const num = Number.parseInt(h[1]!, 10);
    if (num > maxPage && num <= 500) maxPage = num;
  }

  // Approximate by word count if single continuous text (> 320 words ~ 2+ pages)
  const wordCount = trimmed.split(/\s+/).length;
  const wordEstimated = Math.max(1, Math.ceil(wordCount / 300));
  return Math.max(maxPage, wordEstimated);
}

export function verifyLegibility(text: string): CheckFinding {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      check: "legibility",
      passed: false,
      summary: "Uploaded file contains no readable text. Upload a searchable PDF/statement or paste the readable text.",
    };
  }
  const replacementChars = (trimmed.match(/\uFFFD/g) ?? []).length;
  const nonPrintable = (trimmed.match(/[\x00-\x08\x0E-\x1F]/g) ?? []).length;
  const badRatio = (replacementChars + nonPrintable) / trimmed.length;
  if (badRatio > 0.08) {
    return {
      check: "legibility",
      passed: false,
      summary: "Document appears corrupted or binary-encoded without a readable text layer. Export a text-searchable PDF or CSV.",
      details: { corruptedRatio: Number(badRatio.toFixed(3)) },
    };
  }
  const alphaNumCount = (trimmed.match(/[A-Za-z0-9]/g) ?? []).length;
  if (alphaNumCount < 20) {
    return {
      check: "legibility",
      passed: false,
      summary: `Document text is too short to verify (${alphaNumCount} alphanumeric characters found; minimum 20 required).`,
      details: { alphaNumCount },
    };
  }
  return {
    check: "legibility",
    passed: true,
    summary: `Readable document text verified (${alphaNumCount} alphanumeric characters across ~${estimatePageCount(trimmed)} page(s)).`,
    details: { alphaNumCount },
  };
}

/**
 * Legal entity name normalization & role-aware matching across documents (Legal Name + DBA).
 */
const LEGAL_SUFFIX_TOKENS = new Set([
  "pvt", "private", "ltd", "limited", "llc", "inc", "incorporated",
  "corp", "corporation", "co", "company", "llp", "gmbh", "ag", "plc",
  "bv", "nv", "sa", "sarl", "pty", "the", "and",
]);

const ABBREVIATION_MAP: Record<string, string> = {
  constr: "construction",
  svcs: "services",
  svc: "service",
  mgmt: "management",
  intl: "international",
  tech: "technologies",
  mfg: "manufacturing",
  grp: "group",
  assoc: "associates",
  eng: "engineering",
  log: "logistics",
};

export function normalizeEntityCoreTokens(name: string, expandAbbreviations = false): string[] {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map((tok) => (expandAbbreviations && ABBREVIATION_MAP[tok] ? ABBREVIATION_MAP[tok]! : tok))
    .filter((tok) => tok.length > 0 && !LEGAL_SUFFIX_TOKENS.has(tok));
}

export function extractDetectedEntityNameWithSource(
  text: string,
  documentKind?: string,
): { name?: string; explicitHeader: boolean } {
  const isCoiDoc =
    documentKind === "insurance_certificate" ||
    /\b(?:ACORD\s*25|COI|Certificate\s+of\s+(?:Liability\s+)?Insurance|Certificate\s+Holder)\b/i.test(text);
  const headerPatterns = isCoiDoc
    ? [/(?<![A-Za-z])(?<!Additional\s+)(?<!Additional\s+Named\s+)(?:Named\s+Insured|Insured)\s*[:#-]\s*([^\n\r|]{3,140})/i]
    : [
        /(?:^|\n)\s*(?<!Additional\s+)(?<!Additional\s+Named\s+)(?:Named\s+Insured|Insured)\s*[:#-]\s*([^\n\r|]{3,90})/i,
        /(?:Account\s+Holder|Entity\s+Name|Legal\s+Name|Company\s+Name|Taxpayer\s+Name|Vendor\s+Name|Client\s+Name|Business\s+Name|Name\s+of\s+Assessee|Registered\s+Name|Organization\s+Name)\s*[:#-]\s*([^\n\r|]{3,90})/i,
      ];
  for (const regex of headerPatterns) {
    const m = regex.exec(text);
    if (m?.[1]) {
      let rawVal = m[1].trim();
      if (isCoiDoc) {
        // Terminate primary insured extraction before subsequent COI sections/coverages in flattened PDFs
        rawVal = rawVal.split(
          /\b(?:Certificate\s+Holder|Producer|Additional\s+(?:Named\s+)?Insured|Insurer\s+[A-F]|Insurers?\s+Affording|Policy\s+(?:Number|No|Eff|Exp)|Commercial\s+General\s+Liability|General\s+Liability|Workers['’]?\s*Comp|Automobile\s+Liability|Umbrella|Coverages?)\b/i,
        )[0]!.trim();
      }
      const cleaned = rawVal
        .replace(/((?:Pvt\.?\s*Ltd\.?|Private\s+Limited|LLC|L\.L\.C\.|Inc\.?|Incorporated|Corporation|Corp\.?|LLP|GmbH|Limited))\s*,\s*[^,\n\r]+$/i, "$1")
        .replace(/[.,;]+$/, "");
      if (cleaned.length >= 2) {
        return { name: cleaned, explicitHeader: true };
      }
    }
  }
  // On COI documents, NEVER fall back to generic company suffix matching (which would match Certificate Holder!)
  if (isCoiDoc) {
    return { name: undefined, explicitHeader: false };
  }
  const fallbackPatterns = [
    /\bbetween\s+[^\n\r,]{2,60}\s+and\s+([A-Z][A-Za-z0-9&.,' -]{2,70}?(?:Pvt\.?\s*Ltd\.?|Private\s+Limited|LLC|Inc\.?|Corp\.?|LLP|GmbH|Limited))\b/i,
    /\b([A-Z][A-Za-z0-9&' -]{2,55}\s+(?:Pvt\.?\s*Ltd\.?|Private\s+Limited|LLC|L\.L\.C\.|Inc\.?|Incorporated|Corporation|Corp\.?|LLP|GmbH))\b/,
  ];
  for (const regex of fallbackPatterns) {
    const m = regex.exec(text);
    if (m?.[1]) {
      return { name: m[1].trim().replace(/[.,;]+$/, ""), explicitHeader: false };
    }
  }
  return { name: undefined, explicitHeader: false };
}

export function extractDetectedEntityName(text: string): string | undefined {
  return extractDetectedEntityNameWithSource(text).name;
}

export function extractDetectedDbaName(text: string): string | undefined {
  const patterns = [
    /(?:Business\s+name\s*\/\s*disregarded\s+entity\s+name|DBA|d\/b\/a|Doing\s+Business\s+As|Trading\s+As|Trade\s+Name)\s*[:#-]?\s*([^\n\r|]{2,90})/i,
  ];
  for (const regex of patterns) {
    const m = regex.exec(text);
    if (m?.[1]) {
      return m[1].trim().replace(/[.,;]+$/, "");
    }
  }
  return undefined;
}

export function verifyEntityNameMatch(params: {
  text: string;
  expectedEntityName: string;
  detectedEntityName?: string;
  documentKind?: string;
}): {
  passed: boolean;
  detectedEntityName?: string;
  dbaName?: string;
  matchGrade: EntityMatchGrade;
  finding: CheckFinding;
} {
  const expectedTrimmed = params.expectedEntityName.trim();
  if (!expectedTrimmed) {
    return {
      passed: true,
      detectedEntityName: params.detectedEntityName,
      matchGrade: "exact_legal",
      finding: {
        check: "entity_name_match",
        passed: true,
        summary: "No target client entity restriction configured on this portal.",
      },
    };
  }

  const coreTokens = normalizeEntityCoreTokens(expectedTrimmed, false);
  const expandedCoreTokens = normalizeEntityCoreTokens(expectedTrimmed, true);
  const extractedInfo = params.detectedEntityName
    ? { name: params.detectedEntityName, explicitHeader: true }
    : extractDetectedEntityNameWithSource(params.text, params.documentKind);
  const detected = extractedInfo.name;
  const dbaName = extractDetectedDbaName(params.text);
  const isCoiDoc =
    params.documentKind === "insurance_certificate" ||
    /\b(?:ACORD\s*25|COI|Certificate\s+of\s+(?:Liability\s+)?Insurance|Certificate\s+Holder)\b/i.test(params.text);

  const scoreOverlap = (candidate: string, expand: boolean) => {
    const candTokens = normalizeEntityCoreTokens(candidate, expand);
    const expTokens = expand ? expandedCoreTokens : coreTokens;
    const matched = expTokens.filter((t) => candTokens.includes(t)).length;
    const extraInCand = candTokens.filter((t) => !expTokens.includes(t));
    const ratio = expTokens.length > 0 ? matched / expTokens.length : 1;
    return { matched, ratio, extraInCand, candTokens };
  };

  if (detected) {
    const exact = scoreOverlap(detected, false);
    // Exact legal match: 100% of expected core tokens match with ZERO unverified extra qualifiers
    if (exact.ratio === 1 && exact.matched > 0 && exact.extraInCand.length === 0) {
      return {
        passed: true,
        detectedEntityName: detected,
        dbaName,
        matchGrade: "exact_legal",
        finding: {
          check: "entity_name_match",
          passed: true,
          summary: `Entity name '${detected}' matches client record '${expectedTrimmed}'.`,
          details: { expectedEntityName: expectedTrimmed, detectedEntityName: detected, matchGrade: "exact_legal" },
        },
      };
    }

    // Explicit DBA match: document explicitly binds detected legal entity to a DBA matching expected entity
    if (dbaName) {
      const dbaScore = scoreOverlap(dbaName, false);
      if (dbaScore.ratio >= 0.85 && dbaScore.matched > 0 && dbaScore.extraInCand.length === 0) {
        return {
          passed: true,
          detectedEntityName: detected,
          dbaName,
          matchGrade: "explicit_dba",
          finding: {
            check: "entity_name_match",
            passed: true,
            summary: `Explicit DBA '${dbaName}' (Legal Entity: '${detected}') matches client record '${expectedTrimmed}'.`,
            details: { expectedEntityName: expectedTrimmed, detectedEntityName: detected, dbaName, matchGrade: "explicit_dba" },
          },
        };
      }
    }

    // Abbreviated or extra-qualifier candidate: flag for reviewer confirmation
    const expanded = scoreOverlap(detected, true);
    if (expanded.ratio >= 0.85 && expanded.matched > 0 && expanded.extraInCand.length <= 1) {
      return {
        passed: false,
        detectedEntityName: detected,
        dbaName,
        matchGrade: "abbreviated_candidate",
        finding: {
          check: "entity_name_match",
          passed: false,
          summary: `Abbreviated or subsidiary entity name '${detected}' resembles '${expectedTrimmed}' but requires reviewer confirmation.`,
          details: { expectedEntityName: expectedTrimmed, detectedEntityName: detected, matchGrade: "abbreviated_candidate" },
        },
      };
    }

    // When detected came from an unlabeled body match (e.g., supplier row in a CSV ledger) or a dual-party agreement,
    // allow body verification of expected entity — never override an explicit conflicting COI/Account header!
    if (!isCoiDoc && (!extractedInfo.explicitHeader || /\b(?:agreement|contract|engagement\s+letter|msa)\b/i.test(params.text))) {
      const textLower = params.text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ");
      const textTokenSet = new Set(textLower.split(/\s+/).filter(Boolean));
      const allCoreInText = coreTokens.length > 0 && coreTokens.every((t) => textTokenSet.has(t));
      if (allCoreInText) {
        return {
          passed: true,
          detectedEntityName: expectedTrimmed,
          dbaName,
          matchGrade: "exact_legal",
          finding: {
            check: "entity_name_match",
            passed: true,
            summary: `Client entity '${expectedTrimmed}' verified inside document body.`,
            details: { expectedEntityName: expectedTrimmed, alsoMentioned: detected, matchGrade: "exact_legal" },
          },
        };
      }
    }

    return {
      passed: false,
      detectedEntityName: detected,
      dbaName,
      matchGrade: "mismatch",
      finding: {
        check: "entity_name_match",
        passed: false,
        summary: `Entity mismatch: document belongs to '${detected}', which does not match expected client record '${expectedTrimmed}'.`,
        details: { expectedEntityName: expectedTrimmed, detectedEntityName: detected, matchGrade: "mismatch" },
      },
    };
  }

  // On COI documents, NEVER fall back to body token matching when no primary Insured header was found!
  if (isCoiDoc) {
    return {
      passed: false,
      detectedEntityName: undefined,
      dbaName,
      matchGrade: "mismatch",
      finding: {
        check: "entity_name_match",
        passed: false,
        summary: `No primary Insured entity matching '${expectedTrimmed}' was found on this Certificate of Insurance.`,
        details: { expectedEntityName: expectedTrimmed, matchGrade: "mismatch" },
      },
    };
  }

  // No explicit header found — fall back to body token match
  const textLower = params.text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ");
  const textTokenSet = new Set(textLower.split(/\s+/).filter(Boolean));
  const matchedInBody = coreTokens.filter((t) => textTokenSet.has(t)).length;
  const bodyRatio = coreTokens.length > 0 ? matchedInBody / coreTokens.length : 1;
  if (bodyRatio >= 0.85 && matchedInBody > 0) {
    return {
      passed: true,
      detectedEntityName: expectedTrimmed,
      dbaName,
      matchGrade: "exact_legal",
      finding: {
        check: "entity_name_match",
        passed: true,
        summary: `Client entity '${expectedTrimmed}' verified in document text.`,
        details: { expectedEntityName: expectedTrimmed, matchGrade: "exact_legal" },
      },
    };
  }

  return {
    passed: false,
    detectedEntityName: undefined,
    dbaName,
    matchGrade: "mismatch",
    finding: {
      check: "entity_name_match",
      passed: false,
      summary: `Expected client entity '${expectedTrimmed}' was not found on this document. Upload a document issued to '${expectedTrimmed}' or explain any DBA/subsidiary name in chat.`,
      details: { expectedEntityName: expectedTrimmed, matchGrade: "mismatch" },
    },
  };
}

function parseStrictIsoCivilDate(raw: string): string | null {
  const trimmed = raw.trim();
  let y = 0;
  let m = 0;
  let d = 0;

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  } else {
    // US MM/DD/YYYY (standard ACORD 25 format)
    const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
    if (slash) {
      m = Number(slash[1]);
      d = Number(slash[2]);
      y = Number(slash[3]);
    } else {
      const normalized = normalizeToIsoDate(trimmed);
      const iso2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
      if (!iso2) return null;
      y = Number(iso2[1]);
      m = Number(iso2[2]);
      d = Number(iso2[3]);
    }
  }

  if (y < 1990 || y > 2099 || m < 1 || m > 12) return null;
  const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d < 1 || d > maxDay) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseLimitAmount(raw: string): number | undefined {
  const num = Number.parseFloat(raw.replace(/[$,\s]/g, ""));
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

/**
 * Extracts multi-policy insurance evidence from ACORD 25 / COI documents.
 * Segments text strictly from each coverage heading up to the next coverage heading
 * so flattened PDF text NEVER assigns one policy's expiration date to another policy.
 */
export function extractInsurancePolicies(text: string): InsurancePolicyEvidence[] {
  const policies: InsurancePolicyEvidence[] = [];
  const dateValRe = "(20\\d{2}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2}\\/20\\d{2}|[A-Za-z]{3,9}\\s+\\d{1,2},\\s*20\\d{2})";
  const coverageHeadingRe =
    /\b((?:Commercial\s+)?General\s+Liability|CGL|Workers['’]?\s*Comp(?:ensation)?|Auto(?:mobile)?\s+Liability|(?:Umbrella|Excess)\s+Liab(?:ility)?)\b/gi;

  const normalizeCovLabel = (raw: string): string => {
    if (/general\s+liability|^cgl$/i.test(raw)) return "General Liability";
    if (/workers/i.test(raw)) return "Workers Compensation";
    if (/auto/i.test(raw)) return "Automobile Liability";
    return "Umbrella / Excess";
  };

  const headings: Array<{ label: string; index: number }> = [];
  for (const m of text.matchAll(coverageHeadingRe)) {
    headings.push({ label: normalizeCovLabel(m[1]!), index: m.index! });
  }

  for (let i = 0; i < headings.length; i++) {
    const start = headings[i]!.index;
    const end = i + 1 < headings.length ? headings[i + 1]!.index : Math.min(text.length, start + 360);
    const segment = text.slice(start, end);

    const effMatch = new RegExp(`(?:Policy\\s+)?Eff(?:ective)?(?:\\s+Date)?\\s*[:#-]?\\s*${dateValRe}`, "i").exec(segment);
    const expMatch = new RegExp(`(?:Policy\\s+)?Exp(?:iration|ires)?(?:\\s+Date)?\\s*[:#-]?\\s*${dateValRe}`, "i").exec(segment);
    const occMatch = /Each\s+Occurrence\s*[:#-]?\s*\$?\s*([0-9,]+(?:\.[0-9]{2})?)/i.exec(segment);
    const aggMatch = /General\s+Aggregate\s*[:#-]?\s*\$?\s*([0-9,]+(?:\.[0-9]{2})?)/i.exec(segment);

    const effectiveDate = effMatch?.[1] ? parseStrictIsoCivilDate(effMatch[1]) ?? undefined : undefined;
    const expirationDate = expMatch?.[1] ? parseStrictIsoCivilDate(expMatch[1]) ?? undefined : undefined;

    if (effectiveDate || expirationDate || occMatch || aggMatch) {
      policies.push({
        coverageType: headings[i]!.label,
        effectiveDate,
        expirationDate,
        limits: {
          eachOccurrence: occMatch?.[1] ? parseLimitAmount(occMatch[1]) : undefined,
          generalAggregate: aggMatch?.[1] ? parseLimitAmount(aggMatch[1]) : undefined,
          currency: occMatch || aggMatch ? "USD" : undefined,
        },
      });
    }
  }

  // Fallback: generic single Policy Expiration Date if no named coverage heading matched
  if (policies.length === 0) {
    const effMatch = new RegExp(`(?:Policy\\s+)?Effective\\s+Date\\s*[:#-]?\\s*${dateValRe}`, "i").exec(text);
    const expMatch = new RegExp(`(?:Policy\\s+)?Exp(?:iration|ires)\\s*(?:Date)?\\s*[:#-]?\\s*${dateValRe}`, "i").exec(text);
    const occMatch = /Each\s+Occurrence\s*[:#-]?\s*\$?\s*([0-9,]+(?:\.[0-9]{2})?)/i.exec(text);
    const aggMatch = /General\s+Aggregate\s*[:#-]?\s*\$?\s*([0-9,]+(?:\.[0-9]{2})?)/i.exec(text);
    const effectiveDate = effMatch?.[1] ? parseStrictIsoCivilDate(effMatch[1]) ?? undefined : undefined;
    const expirationDate = expMatch?.[1] ? parseStrictIsoCivilDate(expMatch[1]) ?? undefined : undefined;
    if (expirationDate || effectiveDate) {
      policies.push({
        coverageType: "General Policy",
        effectiveDate,
        expirationDate,
        limits: {
          eachOccurrence: occMatch?.[1] ? parseLimitAmount(occMatch[1]) : undefined,
          generalAggregate: aggMatch?.[1] ? parseLimitAmount(aggMatch[1]) : undefined,
          currency: occMatch || aggMatch ? "USD" : undefined,
        },
      });
    }
  }

  return policies;
}

/**
 * Evaluates multi-policy COI expiration against a civil UTC date (`YYYY-MM-DD`).
 * Fails if any required or present policy is expired or not yet effective.
 */
export function verifyPolicyExpiration(params: {
  policies: InsurancePolicyEvidence[];
  requiredCoverageTypes?: string[];
  referenceDateIso?: string;
}): {
  passed: boolean;
  earliestExpiration?: string;
  maxLimit?: number;
  finding: CheckFinding;
} {
  const refIso = params.referenceDateIso ?? new Date().toISOString().slice(0, 10);
  const refMs = Date.parse(`${refIso}T00:00:00Z`);
  const warnWindowMs = 30 * 86_400_000;

  if (params.policies.length === 0) {
    return {
      passed: false,
      finding: {
        check: "expiration_date",
        passed: false,
        summary: "No policy expiration date found on this certificate. Upload a COI showing active Policy Effective and Expiration dates.",
      },
    };
  }

  const expired: string[] = [];
  const notYetEffective: string[] = [];
  const expiringSoon: string[] = [];
  const missingExp: string[] = [];
  let earliestExpiration: string | undefined;
  let maxLimit: number | undefined;

  for (const p of params.policies) {
    if (p.limits.eachOccurrence !== undefined) {
      maxLimit = Math.max(maxLimit ?? 0, p.limits.eachOccurrence);
    }
    if (p.limits.generalAggregate !== undefined) {
      maxLimit = Math.max(maxLimit ?? 0, p.limits.generalAggregate);
    }
    if (!p.expirationDate) {
      missingExp.push(p.coverageType);
      continue;
    }
    if (!earliestExpiration || p.expirationDate < earliestExpiration) {
      earliestExpiration = p.expirationDate;
    }
    const expMs = Date.parse(`${p.expirationDate}T00:00:00Z`);
    if (expMs < refMs) {
      expired.push(`${p.coverageType} (expired ${p.expirationDate})`);
    } else if (expMs - refMs <= warnWindowMs) {
      expiringSoon.push(`${p.coverageType} (expires ${p.expirationDate})`);
    }
    if (p.effectiveDate) {
      const effMs = Date.parse(`${p.effectiveDate}T00:00:00Z`);
      if (effMs > refMs) {
        notYetEffective.push(`${p.coverageType} (effective ${p.effectiveDate})`);
      }
    }
  }

  const missingRequiredTypes = (params.requiredCoverageTypes ?? []).filter(
    (req) => !params.policies.some((p) => p.coverageType.toLowerCase().includes(req.toLowerCase())),
  );

  if (expired.length > 0 || notYetEffective.length > 0 || missingRequiredTypes.length > 0 || missingExp.length > 0) {
    const reasons: string[] = [];
    if (expired.length > 0) reasons.push(`Expired policy: ${expired.join(", ")}`);
    if (notYetEffective.length > 0) reasons.push(`Not yet effective: ${notYetEffective.join(", ")}`);
    if (missingRequiredTypes.length > 0) reasons.push(`Missing required coverage: ${missingRequiredTypes.join(", ")}`);
    if (missingExp.length > 0) reasons.push(`Missing expiration date on: ${missingExp.join(", ")}`);
    return {
      passed: false,
      earliestExpiration,
      maxLimit,
      finding: {
        check: "expiration_date",
        passed: false,
        summary: `${reasons.join("; ")}. Upload a current, active certificate.`,
        details: { referenceDate: refIso, earliestExpiration },
      },
    };
  }

  const soonNote = expiringSoon.length > 0 ? ` Note: expiring within 30 days (${expiringSoon.join(", ")}).` : "";
  return {
    passed: true,
    earliestExpiration,
    maxLimit,
    finding: {
      check: "expiration_date",
      passed: true,
      summary: `Active coverage verified across ${params.policies.length} policy line(s) (earliest expiration ${earliestExpiration}).${soonNote}`,
      details: { referenceDate: refIso, earliestExpiration, maxLimit },
    },
  };
}

export function verifySignature(text: string): {
  passed: boolean;
  signedDate?: string;
  signatoryName?: string;
  finding: CheckFinding;
} {
  const sigMatch =
    /(?:Signed\s+by|Digitally\s+signed\s+by|Authorized\s+Signatory|Signature|Executed\s+by)\s*[:#-]\s*([^\n\r]{2,70})/i.exec(text) ??
    /\/s\/\s*([A-Z][A-Za-z .'-]{2,60})/.exec(text);

  const docusignOrCert = /\b(?:DocuSign\s+Envelope\s+ID|Adobe\s+Sign|Certificate\s+of\s+Completion|Electronically\s+Signed)\b/i.test(text);

  const dateMatch =
    /(?:Date\s+Signed|Signed\s+Date|Effective\s+Date|Executed\s+on|Date)\s*[:#-]\s*(20[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])|[A-Z][a-z]{2,8}\s+[0-3]?[0-9],\s*20[0-9]{2}|[0-3]?[0-9]\s+[A-Z][a-z]{2,8}\s+20[0-9]{2})/i.exec(
      text,
    );

  const normalizedSignedDate = dateMatch?.[1] ? normalizeToIsoDate(dateMatch[1]) : undefined;
  const signatoryName = sigMatch?.[1]?.trim().replace(/^\/s\/\s*/i, "");

  if (sigMatch || docusignOrCert) {
    return {
      passed: true,
      signedDate: normalizedSignedDate,
      signatoryName,
      finding: {
        check: "signature",
        passed: true,
        summary: signatoryName
          ? `Execution signature verified (${signatoryName}${normalizedSignedDate ? ` on ${normalizedSignedDate}` : ""}).`
          : "Electronic execution signature marker verified.",
        details: { signatoryName, signedDate: normalizedSignedDate },
      },
    };
  }

  return {
    passed: false,
    finding: {
      check: "signature",
      passed: false,
      summary: "No execution signature block found (expected 'Signed by:', '/s/', 'Authorized Signatory:', or e-signature envelope ID). Upload the executed copy.",
    },
  };
}

function normalizeToIsoDate(raw: string): string {
  const trimmed = raw.trim();
  if (/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(trimmed)) {
    return trimmed;
  }
  const m1 = /^([A-Za-z]+)\s+([0-3]?[0-9]),\s*(20[0-9]{2})$/.exec(trimmed);
  if (m1) {
    const mm = MONTH_NAME_MAP[m1[1]!.toLowerCase()];
    if (mm) {
      return `${m1[3]}-${String(mm).padStart(2, "0")}-${m1[2]!.padStart(2, "0")}`;
    }
  }
  const m2 = /^([0-3]?[0-9])\s+([A-Za-z]+)\s+(20[0-9]{2})$/.exec(trimmed);
  if (m2) {
    const mm = MONTH_NAME_MAP[m2[2]!.toLowerCase()];
    if (mm) {
      return `${m2[3]}-${String(mm).padStart(2, "0")}-${m2[1]!.padStart(2, "0")}`;
    }
  }
  return trimmed;
}

export function extractClosingBalance(text: string): { amount?: number; currency?: string } {
  const patterns = [
    /(?:Total\s+Closing\s+Balance|Closing\s+Balance|Ending\s+Balance|Total\s+Historical\s+Spend|Total\s+Ad\s+Spend|Total\s+Spend|Net\s+Balance)\s*[:#-]?\s*(INR|USD|EUR|GBP|₹|\$|€|£)?\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi,
  ];
  let lastAmount: number | undefined;
  let lastCurrency: string | undefined;

  for (const regex of patterns) {
    for (const m of text.matchAll(regex)) {
      const rawCurr = m[1]?.trim();
      const rawNum = m[2]!.replace(/,/g, "");
      const parsed = Number.parseFloat(rawNum);
      if (!Number.isNaN(parsed)) {
        lastAmount = parsed;
        if (rawCurr) {
          lastCurrency =
            rawCurr === "₹" ? "INR"
            : rawCurr === "$" ? "USD"
            : rawCurr === "€" ? "EUR"
            : rawCurr === "£" ? "GBP"
            : rawCurr.toUpperCase();
        }
      }
    }
  }
  return { amount: lastAmount, currency: lastCurrency };
}

export interface DeterministicDocumentEvaluation {
  passedSingleDocChecks: boolean;
  checks: CheckFinding[];
  extracted: ExtractedDocumentFields;
}

/**
 * Evaluates a single uploaded document against a slot specification.
 * Note: For `monthCoverage`, multi-upload aggregation across all uploads in the slot
 * is evaluated immediately after combining coveredMonths from prior uploads in the slot.
 */
export function evaluateDocumentAgainstSlot(params: {
  slot: VerificationSlotSpec;
  text: string;
  expectedEntityName: string;
  csvUpload?: boolean;
  priorSlotCoveredMonths?: string[];
  pageCountVerified?: number | null;
  referenceDateIso?: string;
}): DeterministicDocumentEvaluation {
  const checks: CheckFinding[] = [];
  const extracted: ExtractedDocumentFields = {};

  // 1. Legibility check
  const legibility = verifyLegibility(params.text);
  checks.push(legibility);
  if (!legibility.passed) {
    addFailureDetails(checks);
    return { passedSingleDocChecks: false, checks, extracted };
  }

  // 2. Page count check (never let an unknown verified PDF page count silently satisfy minPages > 1)
  const estimatedPages = estimatePageCount(params.text);
  extracted.estimatedPages = estimatedPages;
  if (params.pageCountVerified !== undefined) {
    extracted.pageCountVerified = params.pageCountVerified;
  }
  if (params.slot.minPages > 1 && !params.csvUpload) {
    if (params.pageCountVerified === null) {
      checks.push({
        check: "min_pages",
        passed: false,
        summary: `Page count could not be verified from this PDF structure (minimum ${params.slot.minPages} pages required). Upload a standard searchable PDF or full text.`,
        details: { estimatedPages, minPages: params.slot.minPages, pageCountVerified: null },
      });
    } else {
      const effectivePages = params.pageCountVerified ?? estimatedPages;
      const pagesOk = effectivePages >= params.slot.minPages;
      checks.push({
        check: "min_pages",
        passed: pagesOk,
        summary: pagesOk
          ? `Page count requirement satisfied (${effectivePages} pages detected; minimum ${params.slot.minPages}).`
          : `Incomplete document length: detected ${effectivePages} page(s), but at least ${params.slot.minPages} pages are required.`,
        details: { estimatedPages: effectivePages, minPages: params.slot.minPages },
      });
    }
  }

  // 3. Entity name match
  const detectedEntityInfo = extractDetectedEntityNameWithSource(params.text, params.slot.documentKind);
  if (detectedEntityInfo.name) {
    extracted.entityName = detectedEntityInfo.name;
  }
  if (params.slot.requireEntityNameMatch && params.expectedEntityName.trim().length > 0) {
    const entityRes = verifyEntityNameMatch({
      text: params.text,
      expectedEntityName: params.expectedEntityName,
      documentKind: params.slot.documentKind,
    });
    if (entityRes.detectedEntityName) {
      extracted.entityName = entityRes.detectedEntityName;
    }
    if (entityRes.dbaName) {
      extracted.dbaName = entityRes.dbaName;
    }
    extracted.entityMatchGrade = entityRes.matchGrade;
    checks.push(entityRes.finding);
  }

  // 4. Tax ID / IBAN deterministic checksum validation
  const taxScan = extractAndValidateTaxIds(params.text, params.slot.allowedTaxIdTypes);
  const firstValidNonIban = taxScan.validMatches.find((m) => m.type !== "IBAN");
  const firstValidIban = taxScan.validMatches.find((m) => m.type === "IBAN");

  if (firstValidNonIban) {
    extracted.taxId = firstValidNonIban.normalized;
    extracted.taxIdType = firstValidNonIban.type;
  }
  if (firstValidIban) {
    extracted.iban = firstValidIban.normalized;
    if (!extracted.taxId) {
      extracted.taxId = firstValidIban.normalized;
      extracted.taxIdType = "IBAN";
    }
  }

  if (params.slot.allowedTaxIdTypes && params.slot.allowedTaxIdTypes.length > 0) {
    if (taxScan.validMatches.length > 0) {
      const primary = taxScan.validMatches[0]!;
      checks.push({
        check: "tax_id_checksum",
        passed: true,
        summary: primary.reason,
        details: {
          type: primary.type,
          value: primary.normalized,
          allVerifiedIds: taxScan.validMatches.map((m) => `${m.type}:${m.normalized}`),
        },
      });
    } else if (taxScan.invalidCandidates.length > 0) {
      const firstBad = taxScan.invalidCandidates[0]!;
      checks.push({
        check: "tax_id_checksum",
        passed: false,
        summary: firstBad.reason.includes("Mod-36 checksum mismatch") ? "GSTIN Mod-36 checksum mismatch."
          : firstBad.reason.includes("Mod-97 checksum failed") ? "Mod-97 checksum failed."
          : "Identifier validation failed. Check the original document and upload a corrected copy.",
        ...(firstBad.type === "GSTIN" && {
          repairHint: {
            ...repairLinks,
            recommendedAction: "Recheck all 15 characters against the GST certificate, then upload the corrected document.",
          },
        }),
        details: {
          type: firstBad.type,
          allowedTypes: params.slot.allowedTaxIdTypes,
        },
      });
    } else {
      checks.push({
        check: "tax_id_checksum",
        passed: false,
        summary: `No valid ${params.slot.allowedTaxIdTypes.join(" / ")} identifier found on this document.`,
        details: { allowedTypes: params.slot.allowedTaxIdTypes },
      });
    }
  }

  // 5. Signature verification
  if (params.slot.requireSignature) {
    const sigRes = verifySignature(params.text);
    if (sigRes.signedDate) extracted.signedDate = sigRes.signedDate;
    if (sigRes.signatoryName) extracted.signatoryName = sigRes.signatoryName;
    checks.push(sigRes.finding);
  }

  // 6. Closing balance / spend extraction
  const balance = extractClosingBalance(params.text);
  if (balance.amount !== undefined) {
    extracted.closingBalance = balance.amount;
    if (balance.currency) extracted.currency = balance.currency;
  }

  // 6b. Multi-policy COI / expiration verification
  if (params.slot.requireUnexpired || params.slot.documentKind === "insurance_certificate") {
    const policies = extractInsurancePolicies(params.text);
    if (policies.length > 0) {
      extracted.policies = policies;
    }
    const expRes = verifyPolicyExpiration({
      policies,
      requiredCoverageTypes: params.slot.requiredCoverageTypes,
      referenceDateIso: params.referenceDateIso,
    });
    if (expRes.earliestExpiration) extracted.expirationDate = expRes.earliestExpiration;
    if (expRes.maxLimit !== undefined) extracted.coverageLimit = expRes.maxLimit;
    checks.push(expRes.finding);
  }

  // 7. Contiguous month coverage check (combining prior uploads in this slot if present)
  const docMonths = extractCoveredMonths(params.text, params.csvUpload);
  if (docMonths.length > 0) {
    extracted.coveredMonths = docMonths;
  }
  if (params.slot.monthCoverage) {
    // Match the slot snapshot: other failed checks disqualify this file's months.
    const eligible = checks.every(c => c.passed);
    const combinedMonths = Array.from(
      new Set([...(params.priorSlotCoveredMonths ?? []), ...(eligible ? docMonths : [])]),
    ).sort();
    const covRes = verifyMonthCoverage({
      requiredMonths: params.slot.monthCoverage.requiredMonths,
      coveredMonths: combinedMonths,
    });
    if (!covRes.passed) {
      const recommendedAction = [
        "Detected in this file: " + (docMonths.join(", ") || "none") + ".",
        ...(eligible ? [] : ["Fix the other issues before this file can count toward coverage."]),
        "Still missing across uploads: " + covRes.missingMonths.join(", ") + ".",
        "Upload the missing statements here or paste their actual Statement Period: Month YYYY - Month YYYY.",
        "Use YYYY-MM, DD MMM YYYY or unambiguous DD/MM/YYYY or MM/DD/YYYY dates.",
        "For XLSX export CSV with a Date column. For scans paste searchable text.",
      ].join(" ");
      covRes.finding.repairHint = {
        ...repairLinks,
        detectedMonths: docMonths,
        coveredRequired: covRes.coveredRequired,
        missingMonths: covRes.missingMonths,
        recommendedAction,
      };
      covRes.finding.summary += " " + recommendedAction;
    }
    checks.push(covRes.finding);
  }

  addFailureDetails(checks);
  const allPassed = checks.every((c) => c.passed);
  return {
    passedSingleDocChecks: allPassed,
    checks,
    extracted,
  };
}

export function buildCanonicalFilename(params: {
  clientEntityName: string;
  slotId: string;
  originalFilename: string;
  extracted: ExtractedDocumentFields;
  uploadIndex: number;
}): string {
  const slugify = (s: string) =>
    s
      .trim()
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 36) || "Client";

  const extMatch = /\.([A-Za-z0-9]{2,5})$/.exec(params.originalFilename.trim());
  const ext = extMatch ? extMatch[1]!.toLowerCase() : "txt";

  const entitySlug = slugify(params.clientEntityName);
  const slotSlug = slugify(params.slotId);

  let qualifier = `Doc${String(params.uploadIndex).padStart(2, "0")}`;
  if (params.extracted.coveredMonths && params.extracted.coveredMonths.length > 0) {
    const first = params.extracted.coveredMonths[0]!;
    const last = params.extracted.coveredMonths[params.extracted.coveredMonths.length - 1]!;
    qualifier = first === last ? first : `${first}_to_${last}`;
  } else if (params.extracted.expirationDate) {
    qualifier = `exp_${params.extracted.expirationDate}`;
  } else if (params.extracted.taxId) {
    // Never embed raw Tax IDs in filenames; keep only type + last-4 suffix
    const last4 = params.extracted.taxId.replace(/[^A-Za-z0-9]/g, "").slice(-4);
    qualifier = `${slugify(params.extracted.taxIdType ?? "id")}_${last4 || "verified"}`;
  } else if (params.extracted.signedDate) {
    qualifier = params.extracted.signedDate;
  }

  return `${entitySlug}__${slotSlug}__${qualifier}.${ext}`;
}

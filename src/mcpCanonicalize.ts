import { extractCoveredMonths } from "./validators";

// Only coerce unambiguous calendar months. Leave other strings for ISO validation
// or statement header extraction, and never infer a year from a month number.
function canonicalMonth(value: unknown): unknown {
  if (typeof value !== "string" && typeof value !== "number") return value;
  const text = String(value).trim();
  const compact = /^(20[0-9]{2})(0[1-9]|1[0-2])$/.exec(text);
  if (compact) return compact[1] + "-" + compact[2];
  if (/^[a-z]+\s+20[0-9]{2}$/i.test(text)) return extractCoveredMonths(text)[0] ?? value;
  return value;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const WRAPPER_KEYS = ["payload", "data", "input", "intake", "request"] as const;

const MAX_STRINGIFIED_JSON_LENGTH = 131_072; // 128 KiB
const MAX_UNWRAP_DEPTH = 4;
const MAX_CANONICALIZE_DEPTH = 6;
const MAX_OBJECT_KEYS = 100;
const MAX_ARRAY_ITEMS = 250;

export type McpToolName = "verify_business_identifiers" | "verify_statement_month_coverage";

function createSafeRecord(): Record<string, unknown> {
  return Object.create(null) as Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

function snakeToCamel(key: string): string {
  const trimmed = key.trim();
  if (!trimmed.includes("_")) return trimmed;
  return trimmed.replace(/_+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function tryParseJsonString(value: unknown, expected: "object" | "array" | "any"): unknown {
  if (typeof value !== "string") return undefined;
  if (value.length > MAX_STRINGIFIED_JSON_LENGTH) return undefined;
  const trimmed = value.trim();
  if (trimmed.length < 2) return undefined;

  const isObj = trimmed.startsWith("{") && trimmed.endsWith("}");
  const isArr = trimmed.startsWith("[") && trimmed.endsWith("]");
  if (expected === "object" && !isObj) return undefined;
  if (expected === "array" && !isArr) return undefined;
  if (expected === "any" && !isObj && !isArr) return undefined;

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Prototype-safe, bounded key normalization (snake_case -> camelCase).
 * Strips __proto__, constructor, and prototype keys at every depth.
 */
function sanitizeObjectKeys(
  raw: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> {
  const out = createSafeRecord();
  if (depth >= MAX_CANONICALIZE_DEPTH) {
    return out;
  }

  const keys = Object.keys(raw);
  const limit = Math.min(keys.length, MAX_OBJECT_KEYS);

  // First pass: exact non-snake keys take precedence over snake_case aliases
  for (let i = 0; i < limit; i++) {
    const key = keys[i]!;
    if (isForbiddenKey(key)) continue;
    const camel = snakeToCamel(key);
    if (isForbiddenKey(camel)) continue;
    if (key === camel) {
      out[camel] = sanitizeValue(raw[key], depth + 1);
    }
  }

  // Second pass: snake_case keys fill in only if canonical key is absent
  for (let i = 0; i < limit; i++) {
    const key = keys[i]!;
    if (isForbiddenKey(key)) continue;
    const camel = snakeToCamel(key);
    if (isForbiddenKey(camel)) continue;
    if (key !== camel && !(camel in out)) {
      out[camel] = sanitizeValue(raw[key], depth + 1);
    }
  }

  return out;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth >= MAX_CANONICALIZE_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) return null;
    const len = value.length;
    const arr: unknown[] = new Array(len);
    for (let i = 0; i < len; i++) {
      arr[i] = sanitizeValue(value[i], depth + 1);
    }
    return arr;
  }
  if (isPlainObject(value)) {
    return sanitizeObjectKeys(value, depth);
  }
  return value;
}

const TOOL_DIRECT_KEYS: Record<McpToolName, ReadonlySet<string>> = {
  verify_business_identifiers: new Set([
    "identifier",
    "taxId",
    "id",
    "value",
    "gstin",
    "pan",
    "ein",
    "vat",
    "iban",
    "type",
    "identifierType",
    "taxIdType",
    "idType",
    "format",
    "identifiers",
    "taxIds",
    "ids",
    "items",
    "values",
    "documentText",
    "text",
    "content",
    "document",
    "rawText",
    "allowedTypes",
    "types",
    "filterTypes",
  ]),
  verify_statement_month_coverage: new Set([
    "statements",
    "periods",
    "statementPeriods",
    "documents",
    "files",
    "ranges",
    "requiredStartMonth",
    "startMonth",
    "startDate",
    "windowStart",
    "fromMonth",
    "requiredEndMonth",
    "endMonth",
    "endDate",
    "windowEnd",
    "toMonth",
    "requiredMonthsCount",
    "monthsCount",
    "windowMonths",
    "monthCount",
    "count",
    "requiredMonths",
    "expectedMonths",
  ]),
};

function hasDirectToolKey(obj: Record<string, unknown>, toolName: McpToolName): boolean {
  const directSet = TOOL_DIRECT_KEYS[toolName];
  for (const key of Object.keys(obj)) {
    if (directSet.has(key) || directSet.has(snakeToCamel(key))) {
      return true;
    }
  }
  return false;
}

function unwrapEnvelopes(
  rawArgs: unknown,
  toolName: McpToolName,
): Record<string, unknown> {
  let current: unknown = rawArgs;

  // Handle top-level stringified JSON object arguments
  if (typeof current === "string") {
    const parsed = tryParseJsonString(current, "object");
    if (isPlainObject(parsed)) {
      current = parsed;
    } else {
      return createSafeRecord();
    }
  }

  if (!isPlainObject(current)) {
    return createSafeRecord();
  }

  let obj = sanitizeObjectKeys(current, 0);

  for (let depth = 0; depth < MAX_UNWRAP_DEPTH; depth++) {
    if (hasDirectToolKey(obj, toolName)) {
      break;
    }

    let unwrapped: Record<string, unknown> | null = null;
    for (const wrapperKey of WRAPPER_KEYS) {
      if (!(wrapperKey in obj)) continue;
      const candidate = obj[wrapperKey];
      if (isPlainObject(candidate)) {
        unwrapped = sanitizeObjectKeys(candidate, 0);
        break;
      }
      if (typeof candidate === "string") {
        const parsed = tryParseJsonString(candidate, "object");
        if (isPlainObject(parsed)) {
          unwrapped = sanitizeObjectKeys(parsed, 0);
          break;
        }
      }
    }

    if (!unwrapped) {
      break;
    }
    obj = unwrapped;
  }

  return obj;
}

function pickFirstDefined(obj: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (key in obj && obj[key] !== undefined) {
      return obj[key];
    }
  }
  return undefined;
}

function canonicalizeIdentifierItem(item: unknown): unknown {
  if (typeof item === "string") {
    const parsed = tryParseJsonString(item, "object");
    if (isPlainObject(parsed)) {
      return canonicalizeIdentifierItem(sanitizeObjectKeys(parsed, 0));
    }
    return item;
  }
  if (!isPlainObject(item)) {
    return item;
  }
  const safe = sanitizeObjectKeys(item, 0);
  const out = createSafeRecord();
  const value = pickFirstDefined(safe, ["value", "identifier", "taxId", "id"]);
  if (value !== undefined) {
    out.value = value;
  }
  const type = pickFirstDefined(safe, ["type", "identifierType", "taxIdType", "idType", "format"]);
  if (type !== undefined) {
    out.type = type;
  }
  return out;
}

function canonicalizeStatementItem(item: unknown): unknown {
  item = canonicalMonth(item);
  if (typeof item === "string") {
    const parsed = tryParseJsonString(item, "object");
    if (isPlainObject(parsed)) {
      return canonicalizeStatementItem(sanitizeObjectKeys(parsed, 0));
    }
    return item;
  }
  if (!isPlainObject(item)) {
    return item;
  }
  const safe = sanitizeObjectKeys(item, 0);
  const out = createSafeRecord();

  const label = pickFirstDefined(safe, ["label", "name", "title", "filename", "fileName"]);
  if (label !== undefined) out.label = label;

  const startDate = pickFirstDefined(safe, ["startDate", "fromDate", "periodStart", "from"]);
  if (startDate !== undefined) out.startDate = canonicalMonth(startDate);

  const endDate = pickFirstDefined(safe, ["endDate", "toDate", "periodEnd", "to"]);
  if (endDate !== undefined) out.endDate = canonicalMonth(endDate);

  const startMonth = pickFirstDefined(safe, ["startMonth", "fromMonth"]);
  if (startMonth === undefined && startDate === undefined && safe.month !== undefined) {
    out.startMonth = canonicalMonth(safe.month);
  }
  if (startMonth !== undefined) out.startMonth = canonicalMonth(startMonth);

  const endMonth = pickFirstDefined(safe, ["endMonth", "toMonth"]);
  if (endMonth !== undefined) out.endMonth = canonicalMonth(endMonth);

  const text = pickFirstDefined(safe, ["text", "content", "header", "rawText", "period"]);
  if (text !== undefined) out.text = text;

  return out;
}

function coerceArrayField(raw: unknown): unknown[] | undefined {
  if (Array.isArray(raw)) {
    return raw.length <= MAX_ARRAY_ITEMS ? raw : undefined;
  }
  if (typeof raw === "string") {
    const parsed = tryParseJsonString(raw, "array");
    if (Array.isArray(parsed)) {
      return parsed.length <= MAX_ARRAY_ITEMS ? parsed : undefined;
    }
  }
  return undefined;
}

export function canonicalizeMcpToolArguments(
  toolName: McpToolName,
  rawArgs: unknown,
): Record<string, unknown> {
  const unwrapped = unwrapEnvelopes(rawArgs, toolName);
  const out = createSafeRecord();

  if (toolName === "verify_business_identifiers") {
    let identifier = pickFirstDefined(unwrapped, ["identifier", "taxId", "id", "value"]);
    let type = pickFirstDefined(unwrapped, [
      "type",
      "identifierType",
      "taxIdType",
      "idType",
      "format",
    ]);

    const rawIdentifiers = pickFirstDefined(unwrapped, [
      "identifiers",
      "taxIds",
      "ids",
      "items",
      "values",
    ]);
    const identifiersArr = coerceArrayField(rawIdentifiers);

    const documentText = pickFirstDefined(unwrapped, [
      "documentText",
      "text",
      "content",
      "document",
      "rawText",
    ]);

    // Support shorthand typed keys (e.g. { gstin: "27..." }) when no primary field is set
    if (identifier === undefined && identifiersArr === undefined && documentText === undefined) {
      for (const shorthand of ["gstin", "pan", "ein", "vat", "iban"] as const) {
        if (typeof unwrapped[shorthand] === "string" && unwrapped[shorthand].trim().length > 0) {
          identifier = unwrapped[shorthand];
          if (type === undefined) {
            type = shorthand.toUpperCase();
          }
          break;
        }
      }
    }

    if (identifier !== undefined) out.identifier = identifier;
    if (type !== undefined) out.type = type;
    if (rawIdentifiers !== undefined && !identifiersArr) out.identifiers = null;
    if (identifiersArr !== undefined) {
      out.identifiers = identifiersArr.map((item) => canonicalizeIdentifierItem(item));
    }
    if (documentText !== undefined) out.documentText = documentText;

    const rawAllowed = pickFirstDefined(unwrapped, ["allowedTypes", "types", "filterTypes"]);
    const allowedArr = coerceArrayField(rawAllowed);
    if (allowedArr !== undefined) {
      out.allowedTypes = allowedArr;
    } else if (typeof rawAllowed === "string" && rawAllowed.trim().length > 0) {
      out.allowedTypes = rawAllowed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    } else if (rawAllowed !== undefined) {
      out.allowedTypes = null;
    }

    return out;
  }

  // verify_statement_month_coverage
  const rawStatements = pickFirstDefined(unwrapped, [
    "statements",
    "periods",
    "statementPeriods",
    "documents",
    "files",
    "ranges",
  ]);
  const statementsArr = coerceArrayField(rawStatements);
  if (statementsArr !== undefined) {
    out.statements = statementsArr.map((item) => canonicalizeStatementItem(item));
  } else if (isPlainObject(rawStatements)) {
    out.statements = [canonicalizeStatementItem(rawStatements)];
  }

  const requiredStartMonth = pickFirstDefined(unwrapped, [
    "requiredStartMonth",
    "startMonth",
    "startDate",
    "windowStart",
    "fromMonth",
  ]);
  if (requiredStartMonth !== undefined) out.requiredStartMonth = canonicalMonth(requiredStartMonth);

  const requiredEndMonth = pickFirstDefined(unwrapped, [
    "requiredEndMonth",
    "endMonth",
    "endDate",
    "windowEnd",
    "toMonth",
  ]);
  if (requiredEndMonth !== undefined) out.requiredEndMonth = canonicalMonth(requiredEndMonth);

  const rawCount = pickFirstDefined(unwrapped, [
    "requiredMonthsCount",
    "monthsCount",
    "windowMonths",
    "monthCount",
    "count",
  ]);
  if (typeof rawCount === "number") {
    out.requiredMonthsCount = rawCount;
  } else if (typeof rawCount === "string" && /^\s*\d{1,3}\s*$/.test(rawCount)) {
    out.requiredMonthsCount = Number.parseInt(rawCount.trim(), 10);
  } else if (rawCount !== undefined) {
    out.requiredMonthsCount = null;
  }

  const rawRequiredMonths = pickFirstDefined(unwrapped, ["requiredMonths", "expectedMonths"]);
  const requiredMonthsArr = coerceArrayField(rawRequiredMonths);
  if (requiredMonthsArr !== undefined) {
    out.requiredMonths = requiredMonthsArr.map(canonicalMonth);
  } else if (rawRequiredMonths !== undefined) {
    out.requiredMonths = null;
  }

  return out;
}

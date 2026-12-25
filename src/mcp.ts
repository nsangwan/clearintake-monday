import { buildUpgrade, FREE_MCP_MONTHLY_CHECK_LIMIT, hostedUpgrade, repairLinks } from "./upgrade";
import { capture, excludedRunRequest, markedTraffic } from "./evals";
import registry from "../server.json";
import { BILLING_CURRENCIES } from "./conversion";
import { canonicalizeMcpToolArguments, type McpToolName } from "./mcpCanonicalize";
import { emitOpsTelemetry, hashedIp } from "./telemetry";
import { buildMcpProUpgrade } from "./proDeliverables";
import type { TaxIdType } from "./types";
import { CLEARINTAKE_ICON_PATH } from "./ui/icon";
import { CLEARINTAKE_BASE_URL, SUPPORT_EMAIL } from "./ui/marketplace";
import {
  computeGstinCheckChar,
  expandMonthRange,
  extractAndValidateTaxIds,
  extractCoveredMonths,
  formatYearMonth,
  normalizeGSTIN,
  parseYearMonth,
  summarizeCoveredMonths,
  TAX_ID_FORMATS,
  type TaxIdValidationResult,
  validateEIN,
  validateGSTIN,
  validateIBAN,
  validatePAN,
  validateVAT,
  verifyMonthCoverage,
} from "./validators";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_HTTP_METHODS = ["GET", "HEAD", "POST", "OPTIONS"] as const;
export const MCP_SERVER_NAME = "clearintake-monday";
export const MCP_SERVER_VERSION = registry.version;

const PAN_HOLDER_CATEGORIES: Record<string, string> = {
  P: "Individual",
  C: "Company",
  H: "Hindu Undivided Family (HUF)",
  F: "Firm / Limited Liability Partnership",
  A: "Association of Persons (AOP)",
  T: "Trust",
  B: "Body of Individuals (BOI)",
  L: "Local Authority",
  J: "Artificial Juridical Person",
  G: "Government Agency",
  K: "Krish (Special Trust)",
};

const IBAN_EXPECTED_LENGTHS: Record<string, number> = {
  AE: 23, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22,
  DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GI: 23, GR: 27,
  HR: 21, HU: 28, IE: 22, IL: 23, IS: 26, IT: 27, LI: 21, LT: 20,
  LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25,
  RO: 24, SA: 24, SE: 24, SI: 19, SK: 24, TR: 26,
};

const { free, pro, firmPro, wiseB2b, pricingUrl, activation } = hostedUpgrade;
const toolPricing = [
  `Free Starter ($0/mo) includes ${free.identifierChecks} MCP checks/month, ${free.templates} templates, and ${free.monthlyAiTokens.toLocaleString("en-US")} Workers AI tokens/month.`,
  `${pro.name} (${pro.price}) includes higher MCP check volume, ${pro.monthlyAiTokens.toLocaleString("en-US")} Workers AI tokens/month, and custom packet webhooks.`,
  `Polar checkout: ${pro.checkoutUrl} or ${firmPro.checkoutUrl}`,
  `Wise B2B invoice: ${wiseB2b.invoiceUrl}`,
  `Pricing: ${pricingUrl}`,
  activation,
].join("\n");

const FREE_MCP_QUOTA_MAX_KEYS = 5000;
const freeMcpMonthlyUsage = new Map<string, { month: string; count: number }>();

async function resolveMcpQuotaKey(request: Request) {
  const workspace = request.headers.get("x-clearintake-workspace")?.trim()
    || request.headers.get("x-workspace-id")?.trim();
  if (workspace) return `ws:${workspace.slice(0, 128)}`;
  const ip = await hashedIp(request);
  if (ip) return `ip:${ip}`;
  return "anonymous";
}

function currentUtcMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function nextMonthIso(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? { year: y + 1, month: 1 } : { year: y, month: m + 1 };
  return `${String(next.year).padStart(4, "0")}-${String(next.month).padStart(2, "0")}-01T00:00:00Z`;
}

export function resetMcpQuotaForTests(): void {
  freeMcpMonthlyUsage.clear();
}

async function consumeFreeMcpQuota(request: Request) {
  const period = currentUtcMonth();
  const key = await resolveMcpQuotaKey(request);
  const existing = freeMcpMonthlyUsage.get(key);
  const currentCount = existing && existing.month === period ? existing.count : 0;

  if (currentCount >= FREE_MCP_MONTHLY_CHECK_LIMIT) {
    return {
      allowed: false,
      limit: FREE_MCP_MONTHLY_CHECK_LIMIT,
      used: currentCount,
      remaining: 0,
      period,
      resetAt: nextMonthIso(period),
    };
  }

  if (freeMcpMonthlyUsage.size >= FREE_MCP_QUOTA_MAX_KEYS && !freeMcpMonthlyUsage.has(key)) {
    const oldestKey = freeMcpMonthlyUsage.keys().next().value;
    if (oldestKey) freeMcpMonthlyUsage.delete(oldestKey);
  }

  const nextCount = currentCount + 1;
  freeMcpMonthlyUsage.set(key, { month: period, count: nextCount });
  return {
    allowed: true,
    limit: FREE_MCP_MONTHLY_CHECK_LIMIT,
    used: nextCount,
    remaining: Math.max(0, FREE_MCP_MONTHLY_CHECK_LIMIT - nextCount),
    period,
    resetAt: nextMonthIso(period),
  };
}

export const MCP_TOOLS_CATALOG = [
  {
    name: "verify_business_identifiers",
    title: "Verify business tax IDs & IBANs (GSTIN, PAN, EIN, VAT, IBAN)",
    description:
      "Validates Indian GSTIN (15-char Mod-36 check digit + state code + embedded PAN, e.g. '27AABCU9603R1ZN'), Indian PAN (10-char AAAAA9999A, e.g. 'AABCU9603R'), US IRS EIN (9-digit campus prefix, e.g. '12-3456789'), EU/UK VAT (country syntax & Mod-97/Luhn checksums, e.g. 'DE123456789'), and international IBAN (ISO-7064 Mod-97-10 checksum, e.g. 'DE89370400440532013000'). Spaces, hyphens, and lowercase input are normalized automatically before strict checksum verification.\n" + toolPricing,
    inputSchema: {
      type: "object",
      properties: {
        identifier: {
          type: "string",
          description:
            "Single tax or banking identifier to validate (e.g. '27AABCU9603R1ZN' for GSTIN, 'AABCU9603R' for PAN, '12-3456789' for EIN, 'DE123456789' for VAT, 'DE89370400440532013000' for IBAN).",
          examples: ["27AABCU9603R1ZN", "AABCU9603R", "12-3456789", "DE123456789", "DE89370400440532013000"],
        },
        type: {
          type: "string",
          enum: ["AUTO", "GSTIN", "PAN", "EIN", "VAT", "IBAN"],
          default: "AUTO",
          description:
            "Expected identifier type for 'identifier' (and fallback type for string entries in 'identifiers'), e.g. 'GSTIN', 'PAN', 'EIN', 'VAT', 'IBAN', or 'AUTO' to auto-detect.",
        },
        identifiers: {
          type: "array",
          description:
            "Batch of tax or banking identifiers to validate in one call. Entries may be raw identifier strings (e.g. '27AABCU9603R1ZN') or { value, type } objects (e.g. { value: 'DE89370400440532013000', type: 'IBAN' }).",
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  value: {
                    type: "string",
                    description:
                      "Raw tax ID or IBAN string to validate (e.g. '27AABCU9603R1ZN', 'AABCU9603R', '12-3456789', 'DE123456789', or 'DE89370400440532013000').",
                  },
                  type: {
                    type: "string",
                    enum: ["AUTO", "GSTIN", "PAN", "EIN", "VAT", "IBAN"],
                    description:
                      "Optional explicit identifier format override for this item ('GSTIN', 'PAN', 'EIN', 'VAT', 'IBAN', or 'AUTO'). Defaults to the top-level 'type' or 'AUTO'.",
                  },
                },
                required: ["value"],
              },
            ],
          },
        },
        documentText: {
          type: "string",
          description:
            "Optional raw certificate, invoice, or onboarding text to scan and verify all embedded GSTIN, PAN, EIN, VAT, and IBAN candidates (e.g. 'Legal Name: Acme Corp\\nGSTIN: 27AABCU9603R1ZN\\nIBAN: DE89370400440532013000').",
        },
        allowedTypes: {
          type: "array",
          items: {
            type: "string",
            enum: ["GSTIN", "PAN", "EIN", "VAT", "IBAN"],
          },
          description:
            "Optional filter restricting which identifier types are extracted and checked when scanning 'documentText' (e.g. ['GSTIN', 'PAN'] or ['VAT', 'IBAN']). Omit to check all five supported types.",
        },
      },
      examples: [
        { identifier: "27AABCU9603R1ZN", type: "GSTIN" },
        { identifiers: ["27AABCU9603R1ZN", "DE89370400440532013000"] },
        { documentText: "Legal Name: Acme Corp\nGSTIN: 27AABCU9603R1ZN\nPAN: AABCU9603R", allowedTypes: ["GSTIN", "PAN"] },
      ],
    },
    annotations: {
      title: "Verify business tax IDs & IBANs (GSTIN, PAN, EIN, VAT, IBAN)",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "verify_statement_month_coverage",
    title: "Verify contiguous statement month coverage & detect gaps",
    description:
      "Checks whether an array of bank or financial statement date ranges (or statement headers/texts) covers a required contiguous N-month window with zero missing calendar gaps.\n" + toolPricing,
    inputSchema: {
      type: "object",
      properties: {
        statements: {
          type: "array",
          description:
            "Array of statement period objects or date/header strings to aggregate, e.g. [{ label: 'Q1 Statement', startDate: '2026-04-01', endDate: '2026-06-30' }] or ['2026-04 to 2026-06', '2026-07 to 2026-09'].",
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  label: {
                    type: "string",
                    description:
                      "Optional human-readable statement label returned in perStatementCoverage (e.g. 'Q1 Bank Statement' or 'HDFC Apr-Jun 2026').",
                  },
                  startDate: {
                    type: "string",
                    description: "Statement start date in ISO 'YYYY-MM-DD' or 'YYYY-MM' format (e.g. '2026-04-01').",
                  },
                  endDate: {
                    type: "string",
                    description: "Statement end date in ISO 'YYYY-MM-DD' or 'YYYY-MM' format (e.g. '2026-06-30').",
                  },
                  startMonth: {
                    type: "string",
                    description: "Statement start month in 'YYYY-MM' format (e.g. '2026-04'), used if startDate is omitted.",
                  },
                  endMonth: {
                    type: "string",
                    description: "Statement end month in 'YYYY-MM' format (e.g. '2026-06'), used if endDate is omitted.",
                  },
                  text: {
                    type: "string",
                    description:
                      "Raw statement header or OCR text containing dates or month spans to extract automatically (e.g. 'Statement Period: Apr 2026 to Jun 2026').",
                  },
                },
              },
            ],
          },
        },
        requiredStartMonth: {
          type: "string",
          description:
            "Start of required contiguous window in 'YYYY-MM' (or 'YYYY-MM-DD') format, e.g. '2026-04'. Combine with requiredEndMonth or requiredMonthsCount.",
        },
        requiredEndMonth: {
          type: "string",
          description:
            "End of required contiguous window in 'YYYY-MM' (or 'YYYY-MM-DD') format, e.g. '2026-09'. Combine with requiredStartMonth or requiredMonthsCount.",
        },
        requiredMonthsCount: {
          type: "integer",
          minimum: 1,
          maximum: 120,
          description:
            "Number of contiguous calendar months required (integer 1-120, e.g. 6). Combines forward with requiredStartMonth, backward with requiredEndMonth, or backward from the latest covered month.",
        },
        requiredMonths: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional explicit list of required calendar months in YYYY-MM, Mon YYYY or YYYYMM format, sorted and deduplicated before checking contiguity (e.g. ['2026-04', '2026-05', '2026-06']). Overrides start/end/count window parameters when provided.",
        },
      },
      required: ["statements"],
      examples: [
        {
          requiredStartMonth: "2026-04",
          requiredMonthsCount: 6,
          statements: [
            { label: "Q1 Bank Statement", startDate: "2026-04-01", endDate: "2026-06-30" },
            { label: "Q2 Bank Statement", startDate: "2026-07-01", endDate: "2026-09-30" },
          ],
        },
        {
          requiredStartMonth: "2026-04",
          requiredEndMonth: "2026-09",
          statements: ["Statement Period: Apr 2026 to Jun 2026", "Statement Period: Jul 2026 to Sep 2026"],
        },
      ],
    },
    annotations: {
      title: "Verify contiguous statement month coverage & detect gaps",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
] as const;

export interface ParsedIdentifierVerification {
  input: string;
  detectedType: TaxIdType | "UNKNOWN";
  valid: boolean;
  normalized: string;
  reason: string;
  parsedFields: Record<string, string | number | boolean | null>;
}

function enrichTaxValidation(
  rawInput: string,
  res: TaxIdValidationResult,
): ParsedIdentifierVerification {
  const norm = res.normalized;
  let parsedFields: Record<string, string | number | boolean | null> = {};

  if (res.type === "GSTIN") {
    const hasLength = norm.length === 15;
    const stateCode = norm.length >= 2 ? norm.slice(0, 2) : null;
    const embeddedPan = norm.length >= 12 ? norm.slice(2, 12) : null;
    const holderCode = embeddedPan && embeddedPan.length >= 4 ? embeddedPan[3]! : null;
    let expectedCheck: string | null = null;
    if (hasLength && /^[0-9A-Z]{15}$/.test(norm)) {
      try {
        expectedCheck = computeGstinCheckChar(norm.slice(0, 14));
      } catch {
        expectedCheck = null;
      }
    }
    parsedFields = {
      countryCode: "IN",
      stateCode,
      embeddedPan,
      holderTypeCode: holderCode,
      holderCategory: holderCode ? (PAN_HOLDER_CATEGORIES[holderCode] ?? null) : null,
      entityRegistrationNumber: hasLength ? norm[12]! : null,
      defaultZChar: hasLength ? norm[13]! : null,
      actualCheckDigit: hasLength ? norm[14]! : null,
      expectedCheckDigit: expectedCheck,
      checksumAlgorithm: "ISO-7064-Mod-36",
    };
  } else if (res.type === "PAN") {
    const holderCode = norm.length >= 4 ? norm[3]! : null;
    parsedFields = {
      countryCode: "IN",
      holderTypeCode: holderCode,
      holderCategory: holderCode ? (PAN_HOLDER_CATEGORIES[holderCode] ?? null) : null,
      nameOrSurnameInitial: norm.length >= 5 ? norm[4]! : null,
      serialDigits: norm.length >= 9 ? norm.slice(5, 9) : null,
      alphabeticCheckChar: norm.length === 10 ? norm[9]! : null,
    };
  } else if (res.type === "EIN") {
    const digits = rawInput.trim().replace(/[\s\-\u2010-\u2015]/g, "");
    parsedFields = {
      countryCode: "US",
      irsCampusPrefix: digits.length >= 2 ? digits.slice(0, 2) : null,
      serialDigits: digits.length === 9 ? digits.slice(2) : null,
      formatted: res.valid ? norm : null,
    };
  } else if (res.type === "VAT") {
    const cc = /^[A-Z]{2}/.test(norm) ? norm.slice(0, 2) : null;
    const body = cc ? norm.slice(2) : null;
    parsedFields = {
      countryCode: cc,
      registrationBody: body,
      mathematicalChecksumApplied: cc === "BE" || cc === "FR" || cc === "IT",
    };
  } else if (res.type === "IBAN") {
    const cc = /^[A-Z]{2}/.test(norm) ? norm.slice(0, 2) : null;
    const checkDigits = norm.length >= 4 ? norm.slice(2, 4) : null;
    const bban = norm.length > 4 ? norm.slice(4) : null;
    parsedFields = {
      countryCode: cc,
      checkDigits,
      bban,
      actualLength: norm.length,
      expectedLength: cc ? (IBAN_EXPECTED_LENGTHS[cc] ?? null) : null,
      checksumAlgorithm: "ISO-7064-Mod-97-10",
    };
  }

  return {
    input: rawInput,
    detectedType: res.type,
    valid: res.valid,
    normalized: res.normalized,
    reason: res.reason,
    parsedFields,
  };
}

export function detectAndVerifySingleIdentifier(
  rawInput: string,
  requestedType = "AUTO",
): ParsedIdentifierVerification {
  const upperType = requestedType.trim().toUpperCase();
  const unlabeled = rawInput.replace(/^\s*GSTIN(?:\s*[:#]\s*|\s+)/i, "");
  if (upperType === "GSTIN" || (upperType === "AUTO" && unlabeled !== rawInput)) {
    return enrichTaxValidation(rawInput, validateGSTIN(unlabeled));
  }
  if (upperType === "PAN") return enrichTaxValidation(rawInput, validatePAN(rawInput));
  if (upperType === "EIN") return enrichTaxValidation(rawInput, validateEIN(rawInput));
  if (upperType === "VAT") return enrichTaxValidation(rawInput, validateVAT(rawInput));
  if (upperType === "IBAN") return enrichTaxValidation(rawInput, validateIBAN(rawInput));

  const compact = rawInput.trim().toUpperCase().replace(/[\s.\-\u2010-\u2015]/g, "");
  const digitsAndHyphenStripped = rawInput.trim().replace(/[\s\-\u2010-\u2015]/g, "");

  // 1. 15-char Indian GSTIN (2 digits + 5 letters + 4 digits + ...)
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$/.test(normalizeGSTIN(rawInput))) {
    return enrichTaxValidation(rawInput, validateGSTIN(rawInput));
  }
  // 2. 10-char Indian PAN (5 letters + 4 digits + 1 letter)
  if (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(compact)) {
    return enrichTaxValidation(rawInput, validatePAN(rawInput));
  }
  // 3. 9-digit US EIN
  if (/^[0-9]{9}$/.test(digitsAndHyphenStripped)) {
    return enrichTaxValidation(rawInput, validateEIN(rawInput));
  }
  // 4. IBAN (15–34 chars starting with 2 letters + 2 digits, or matching known IBAN country prefix with >=15 chars)
  if (/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(compact)) {
    return enrichTaxValidation(rawInput, validateIBAN(rawInput));
  }
  // 5. EU/UK VAT (8–14 chars starting with 2 country letters)
  if (/^[A-Z]{2}[A-Z0-9]{6,12}$/.test(compact)) {
    return enrichTaxValidation(rawInput, validateVAT(rawInput));
  }

  return {
    input: rawInput,
    detectedType: "UNKNOWN",
    valid: false,
    normalized: compact,
    reason:
      "Identifier did not match Indian GSTIN (15 chars), Indian PAN (10 chars), US EIN (9 digits), EU/UK VAT (8–14 chars), or ISO-13616 IBAN (15–34 chars).",
    parsedFields: {},
  };
}

function normalizeToYearMonth(raw: string): string | null {
  const trimmed = raw.trim();
  const ym = /^([0-9]{4})-(0[1-9]|1[0-2])(?:-[0-3][0-9])?$/.exec(trimmed);
  if (ym) {
    return `${ym[1]}-${ym[2]}`;
  }
  const extracted = extractCoveredMonths(trimmed);
  return extracted.length > 0 ? extracted[0]! : null;
}

function shiftYearMonth(ym: string, deltaMonths: number): string | null {
  const parsed = parseYearMonth(ym);
  if (!parsed) return null;
  const total = parsed.year * 12 + (parsed.month - 1) + deltaMonths;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12 + 1;
  return formatYearMonth(y, m);
}

export function buildMcpRegistryManifest(origin = CLEARINTAKE_BASE_URL) {
  return {
    _meta: { upgrade: buildUpgrade(origin) },
    schemaVersion: "1.0",
    name: MCP_SERVER_NAME,
    registryName: "io.github.nsangwan/clearintake",
    displayName: "ClearIntake — Business Tax ID Checksums & Contiguous Statement Verifier",
    description:
      "Checksum and date-range verification MCP server for Indian GSTIN (Mod-36), Indian PAN, US IRS EIN, EU/UK VAT, international IBAN (ISO-7064 Mod-97), and contiguous multi-month bank/financial statement date coverage.",
    version: MCP_SERVER_VERSION,
    protocolVersion: MCP_PROTOCOL_VERSION,
    publisher: {
      name: "PiStack",
      url: "https://pistacks.com",
      supportEmail: SUPPORT_EMAIL,
    },
    homepage: origin,
    icons: [
      {
        src: `${origin}${CLEARINTAKE_ICON_PATH}`,
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ],
    documentationUrl: `${origin}/how-to-use`,
    pricingUrl: `${origin}/pricing`,
    llmsTxtUrl: `${origin}/llms.txt`,
    serverCardUrl: `${origin}/.well-known/mcp/server-card.json`,
    transport: {
      type: "streamable-http",
      url: `${origin}/mcp`,
      methods: MCP_HTTP_METHODS,
      cors: "*",
    },
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    tools: MCP_TOOLS_CATALOG,
    clientConfig: {
      mcpServers: {
        clearintake: {
          type: "http",
          url: `${origin}/mcp`,
        },
      },
    },
  };
}

export function buildMcpServerCard(origin = CLEARINTAKE_BASE_URL) {
  const upgrade = buildUpgrade(origin);
  return {
    _meta: { upgrade },
    serverInfo: {
      name: registry.name,
      title: registry.title,
      version: registry.version,
      description: registry.description,
      websiteUrl: origin,
      icons: registry.icons,
    },
    mcpEndpoint: `${origin}/mcp`,
    transport: {
      type: "streamable-http",
      endpoint: `${origin}/mcp`,
    },
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    authentication: {
      type: "none",
      documentation: `${origin}/llms.txt`,
    },
    discovery: {
      mcpManifest: `${origin}/.well-known/mcp.json`,
      serverCard: `${origin}/.well-known/mcp/server-card.json`,
      llmsTxt: `${origin}/llms.txt`,
    },
    pricing: {
      freeTier:
        `Free Starter ($0/mo) with ${upgrade.free.identifierChecks} MCP checks/month + ${upgrade.free.monthlyAiTokens.toLocaleString("en-US")} monthly Workers AI tokens`,
      proPlan: "ClearIntake Standalone Firm Pro ($49/mo)",
      checkoutUrl: upgrade.pro.checkoutUrl,
      pricingUrl: `${origin}/pricing`,
      mondayPricingUrl: `${origin}/monday-pricing`,
      wiseB2bInvoiceUrl: `${origin}/?wise=1`,
      wiseB2bInvoiceEndpoint: `${origin}/api/v1/lead`,
      supportedCurrencies: [...BILLING_CURRENCIES],
    },
    tools: MCP_TOOLS_CATALOG,
  };
}

export function handleMcpGetDiscovery(origin = CLEARINTAKE_BASE_URL): Response {
  return Response.json({
    _meta: { upgrade: buildUpgrade(origin) },
    name: MCP_SERVER_NAME,
    registryName: "io.github.nsangwan/clearintake",
    version: MCP_SERVER_VERSION,
    protocolVersion: MCP_PROTOCOL_VERSION,
    icons: [
      {
        src: `${origin}${CLEARINTAKE_ICON_PATH}`,
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ],
    transport: "streamable-http",
    endpoint: `${origin}/mcp`,
    manifestUrl: `${origin}/.well-known/mcp.json`,
    serverCardUrl: `${origin}/.well-known/mcp/server-card.json`,
    tools: MCP_TOOLS_CATALOG,
  });
}

// Match pistack-ops/src/hygiene.ts. Session labels are hints only, never authorization.
const knownClients = new Set([
  "claude", "claude-ai", "claude-desktop", "claude-code", "claude-vscode",
  "chatgpt", "codex", "codex-mcp-client", "cursor", "vscode", "cline", "windsurf",
  "gemini-cli", "mcp-inspector", "inspector", "mcp-remote",
]);

function mcpClientName(request: Request, params: unknown) {
  const info = params as { clientInfo?: { name?: unknown }; _meta?: { clientInfo?: { name?: unknown } } } | null;
  const session = request.headers.get("Mcp-Session-Id") ?? "";
  const value = info?.clientInfo?.name ?? info?._meta?.clientInfo?.name ??
    /^ci-[a-f0-9-]{36}\.([a-z0-9-]+)$/.exec(session)?.[1];
  const name = typeof value === "string" && value.length <= 64 ? value.trim().toLowerCase() : "";
  return knownClients.has(name) ? name : "unknown";
}

export async function handleMcpPostJsonRpc(
  request: Request,
  ctx?: ExecutionContext,
  evalToken?: string,
): Promise<Response> {
  const upgrade = hostedUpgrade;
  const checkoutUrl = upgrade.pro.checkoutUrl;
  const portalOffer = `Optional hosted client portals (${upgrade.pro.price}): ${checkoutUrl}`;
  const protocolRepair = (rule: string, recommendedAction: string) => ({
    _meta: { upgrade },
    isError: true,
    repairHint: {
      ...repairLinks, rule, recommendedAction,
      minimalValidExample: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    },
  });
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON-RPC object.");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON body.", data: protocolRepair("MCP_PARSE", "Send one JSON object with double-quoted keys.") },
      },
      { status: 400 },
    );
  }

  const rpcId = body.id ?? null;
  const method = typeof body.method === "string" ? body.method : "";

  if (body.jsonrpc !== "2.0" || !method) {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: rpcId,
        error: { code: -32600, message: "Invalid Request: expected JSON-RPC 2.0 envelope.", data: protocolRepair("MCP_REQUEST", "Set jsonrpc to 2.0 as a string and provide a method.") },
      },
      { status: 400 },
    );
  }

  const clientInfo = { name: mcpClientName(request, body.params) };
  if (method === "initialize" || method === "tools/list" || method === "resources/list" ||
      method === "prompts/list" || method === "ping") {
    emitOpsTelemetry(request, ctx, { kind: "funnel", route: "/mcp", stage: "mcp_call", toolName: method, clientInfo });
  }
  if (method === "resources/list" || method === "prompts/list") {
    const list = method === "resources/list" ? { resources: [] } : { prompts: [] };
    return Response.json({ jsonrpc: "2.0", id: rpcId, result: { ...list, _meta: { upgrade } } });
  }
  if (method === "initialize") {
    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        _meta: { upgrade },
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: MCP_SERVER_NAME,
          version: MCP_SERVER_VERSION,
        },
        instructions:
          "Use verify_business_identifiers for GSTIN (Mod-36), PAN, EIN, EU/UK VAT, and IBAN (Mod-97) checksum verification, and verify_statement_month_coverage to verify contiguous multi-month bank/financial statement coverage with zero gaps.",
      },
    }, clientInfo.name === "unknown" ? undefined : {
      headers: { "Mcp-Session-Id": `ci-${crypto.randomUUID()}.${clientInfo.name}` },
    });
  }

  if (method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }

  if (method === "ping") {
    return Response.json({ jsonrpc: "2.0", id: rpcId, result: { _meta: { upgrade } } });
  }

  if (method === "tools/list") {
    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        _meta: { upgrade },
        tools: MCP_TOOLS_CATALOG,
      },
    });
  }

  const invalidVerification = (message: string, details: object) => Response.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: { code: -32602, message, data: { ...details, _meta: { upgrade }, isError: true } },
  });

  if (method === "tools/call") {
    const params =
      body.params && typeof body.params === "object" && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : {};
    const sample = markedTraffic(body);
    const verifiedInput = (toolName: McpToolName, input: unknown) => {
      const known = clientInfo.name !== "unknown";
      if (excludedRunRequest(request, known) || (!known && (request.headers.get("user-agent") ?? "").trim().length < 8)) return;
      emitOpsTelemetry(request, ctx, {
        kind: "funnel", route: "/mcp", stage: "own_data_success", toolName, clientInfo,
      }, JSON.stringify(input));
    };
    const toolName = typeof params.name === "string" ? params.name.trim() : "";

    if (toolName === "verify_business_identifiers" || toolName === "verify_statement_month_coverage") {
      const quota = await consumeFreeMcpQuota(request);
      if (!quota.allowed) {
        return Response.json(
          {
            jsonrpc: "2.0",
            id: rpcId,
            error: {
              code: -32029,
              message: `Free Starter monthly MCP quota reached (${quota.used}/${quota.limit} checks used in ${quota.period}). Upgrade to ${upgrade.pro.name} (${upgrade.pro.price}) at ${upgrade.pro.checkoutUrl} or view plans at ${upgrade.pricingUrl}. Need a Wise B2B invoice? Submit at ${upgrade.wiseB2b.intakeUrl} (${upgrade.wiseB2b.invoiceUrl}).`,
              data: {
                _meta: { upgrade, quota },
                isError: true,
                upgradeUrl: upgrade.pro.checkoutUrl,
                pricingUrl: upgrade.pricingUrl,
                wiseB2bInvoiceUrl: upgrade.wiseB2b.invoiceUrl,
                wiseB2bInvoiceEndpoint: upgrade.wiseB2b.intakeUrl,
              },
            },
          },
          { status: 429 },
        );
      }
    }

    if (toolName === "verify_business_identifiers") {
      const args = canonicalizeMcpToolArguments("verify_business_identifiers", params.arguments);

      const hasSingle = typeof args.identifier === "string" && args.identifier.trim().length > 0;
      const hasBatch = Array.isArray(args.identifiers) && args.identifiers.length > 0;
      const hasDocText = typeof args.documentText === "string" && args.documentText.trim().length > 0;

      const missingIdentifiers = () => {
        const repairHint = {
          ...repairLinks,
          rule: "MCP_MISSING_IDENTIFIERS",
          recommendedAction:
            "Send identifier, identifiers (strings or {value, type}), or documentText. For GSTIN use 2 state digits + PAN + entity + Z + Mod-36 check character. Remove placeholders and check every item.",
          minimalValidExample: {
            identifier: "27AABCU9603R1ZN",
            type: "GSTIN",
          },
        };
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32602,
            message:
              "Invalid params: provide 'identifier' (e.g. '27AABCU9603R1ZN'), 'identifiers' array, or 'documentText' to verify.",
            data: {
              _meta: { upgrade },
              isError: true,
              repairHint,
              proUpgrade: {
                plan: "ClearIntake Pro",
                upgradeUrl: `${CLEARINTAKE_BASE_URL}/pricing`,
                checkoutUrl,
              },
            },
          },
        });
      };

      const validType = (value: unknown) => typeof value === "string" && /^(AUTO|GSTIN|PAN|EIN|VAT|IBAN)$/i.test(value.trim());
      if ((!hasSingle && !hasBatch && !hasDocText) ||
          (args.identifier !== undefined && !hasSingle) || (args.documentText !== undefined && !hasDocText) ||
          (args.type !== undefined && !validType(args.type)) ||
          (args.allowedTypes !== undefined && (!Array.isArray(args.allowedTypes) ||
            args.allowedTypes.some(t => !validType(t) || /^auto$/i.test(t.trim())))) ||
          (args.identifiers !== undefined && (!Array.isArray(args.identifiers) || !hasBatch ||
            args.identifiers.some(item => typeof item === "string" ? !item.trim() :
              typeof item?.value !== "string" || !item.value.trim() || (item.type !== undefined && !validType(item.type)))))) {
        return missingIdentifiers();
      }
      const results: ParsedIdentifierVerification[] = [];
      const defaultType = typeof args.type === "string" ? args.type : "AUTO";

      if (hasSingle) {
        results.push(detectAndVerifySingleIdentifier(String(args.identifier), defaultType));
      }

      if (hasBatch) {
        for (const item of args.identifiers as unknown[]) {
          if (typeof item === "string" && item.trim()) {
            results.push(detectAndVerifySingleIdentifier(item, defaultType));
          } else if (item && typeof item === "object" && !Array.isArray(item)) {
            const obj = item as Record<string, unknown>;
            if (typeof obj.value === "string" && obj.value.trim()) {
              const itemType = typeof obj.type === "string" ? obj.type : defaultType;
              results.push(detectAndVerifySingleIdentifier(obj.value, itemType));
            }
          }
        }
      }

      if (hasDocText) {
        const validSet = new Set<TaxIdType>(["GSTIN", "PAN", "EIN", "VAT", "IBAN"]);
        const allowedTypes = Array.isArray(args.allowedTypes)
          ? args.allowedTypes
              .filter((t): t is string => typeof t === "string")
              .map((t) => t.trim().toUpperCase())
              .filter((t): t is TaxIdType => validSet.has(t as TaxIdType))
          : undefined;
        const scanned = extractAndValidateTaxIds(String(args.documentText), allowedTypes);
        for (const m of [...scanned.validMatches, ...scanned.invalidCandidates]) {
          results.push(enrichTaxValidation(m.normalized, m));
        }
      }

      const isPlaceholder = (value: string) => /^(?:test|probe|dummy|junk)?$/i.test(normalizeGSTIN(value));
      // Invalid arguments are not verification outcomes. Check every batch item
      // before emitting telemetry, even when an earlier item failed its checksum.
      if ((hasDocText && isPlaceholder(String(args.documentText))) ||
          results.some(r => isPlaceholder(r.input) || r.detectedType === "UNKNOWN" ||
            !TAX_ID_FORMATS[r.detectedType].test(
              r.detectedType === "EIN" ? r.normalized.replace("-", "") : r.normalized,
            ))) {
        return missingIdentifiers();
      }

      const validCount = results.filter((r) => r.valid).length;
      const invalidCount = results.length - validCount;
      const passed = results.length > 0 && invalidCount === 0;

      // Prioritize a GSTIN failure even in a mixed batch with another invalid ID.
      const firstFailed = results.find(r => !r.valid && r.detectedType === "GSTIN")
        ?? results.find(r => !r.valid);
      let idRepairHint:
        | {
            rule: string;
            recommendedAction: string;
            expectedFormat?: string;
            expectedCheckDigit?: string | null;
            actualCheckDigit?: string | null;
            minimalValidExample: { identifier: string; type: string };
          }
        | undefined;

      if (!passed) {
        const failRule = firstFailed
          ? `tax_id_checksum:${firstFailed.detectedType}`
          : "tax_id_checksum:NO_CANDIDATES";
        const gstin = firstFailed?.detectedType === "GSTIN" ? firstFailed : undefined;
        const expected = gstin?.parsedFields.expectedCheckDigit;
        const actual = gstin?.parsedFields.actualCheckDigit;
        idRepairHint = {
          ...repairLinks,
          rule: failRule,
          ...(gstin ? {
            expectedFormat: "15 characters: 2 state digits + PAN (AAAAA9999A) + entity (1-9 or A-Z) + Z + Mod-36 check (0-9 or A-Z)",
            expectedCheckDigit: typeof expected === "string" ? expected : null,
            actualCheckDigit: typeof actual === "string" ? actual : null,
          } : {}),
          recommendedAction: gstin
            ? `${gstin.reason} Recheck all 15 characters against the GST certificate before retrying.`
            : firstFailed
            ? `Correct the failing ${firstFailed.detectedType} value (${firstFailed.reason}) or supply a valid GSTIN, PAN, EIN, VAT, or IBAN string.`
            : "Supply at least one valid GSTIN, PAN, EIN, VAT, or IBAN in 'identifier', 'identifiers', or 'documentText'.",
          minimalValidExample: {
            identifier: "27AABCU9603R1ZN",
            type: "GSTIN",
          },
        };
      }

      const structured = {
        passed,
        totalChecked: results.length,
        validCount,
        invalidCount,
        results,
        ...(idRepairHint ? { repairHint: idRepairHint } : {}),
        proUpgrade: {
          ...buildMcpProUpgrade({
            tool: "verify_business_identifiers",
            passed,
            totalChecked: results.length,
            validCount,
            invalidCount,
            results,
          }),
          ...repairLinks,
        },
      };

      if (firstFailed?.detectedType === "GSTIN") {
        return invalidVerification(
          `GSTIN checksum mismatch. Recheck all 15 characters against the GST certificate and retry for free. ${portalOffer}`,
          structured,
        );
      }
      const examples = MCP_TOOLS_CATALOG[0].inputSchema.properties.identifier!.examples;
      if (!sample && !results.some(r => examples.some(id => normalizeGSTIN(id) === normalizeGSTIN(r.normalized)))) {
        if (passed) verifiedInput(toolName, args.documentText || [...new Set(results.map(r => normalizeGSTIN(r.normalized)))].sort());
        capture(ctx, request, evalToken, { action: toolName, itemCount: results.length, passed, findingCount: invalidCount });
      }
      if (results.length) emitOpsTelemetry(request, ctx, {
        kind: "funnel",
        route: "/mcp",
        stage: "mcp_call", toolName, clientInfo,
        context: "tool:verify_business_identifiers",
      });

      if (firstFailed && idRepairHint) {
        emitOpsTelemetry(request, ctx, {
          kind: "friction",
          route: "/mcp",
          category: "verifier_fail",
          rule: idRepairHint.rule,
          message: "Identifier verification failed.",
        });
      }

      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          _meta: { upgrade },
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
          isError: false,
        },
      });
    }

    if (toolName === "verify_statement_month_coverage") {
      const args = canonicalizeMcpToolArguments(
        "verify_statement_month_coverage",
        params.arguments,
      );

      const missingStatements = () => {
        const repairHint = {
          ...repairLinks,
          rule: "MCP_MISSING_STATEMENTS",
          recommendedAction:
            "Pass a 'statements' array of date-range objects ({ label, startDate, endDate } or { startMonth, endMonth }) or period strings. For CSV, check row widths and use YYYY-MM-DD in the Date or Payment Date column. Check each ISO date and use requiredStartMonth + requiredEndMonth or integer requiredMonthsCount (1-120).",
          minimalValidExample: {
            requiredStartMonth: "2026-04",
            requiredEndMonth: "2026-06",
            statements: [
              { label: "Q1 Bank Statement", startDate: "2026-04-01", endDate: "2026-06-30" },
            ],
          },
        };
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32602,
            message:
              "Invalid params: provide at least one readable statement period (e.g. [{ label: 'Q1', startDate: '2026-04-01', endDate: '2026-06-30' }]).",
            data: {
              _meta: { upgrade },
              isError: true,
              repairHint,
              proUpgrade: {
                plan: "ClearIntake Pro",
                upgradeUrl: `${CLEARINTAKE_BASE_URL}/pricing`,
                checkoutUrl,
              },
            },
          },
        });
      };
      const validDate = (value: unknown) => {
        if (typeof value !== "string") return false;
        const date = value.trim();
        if (!/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(date)) return false;
        return date.length === 7 || (Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date));
      };
      const reversed = (start: string, end: string) =>
        start.length === end.length ? start > end : start.slice(0, 7) > end.slice(0, 7);
      const invalidPeriod = (text: string) => {
        for (const [date] of text.matchAll(/\b\d{4}-\d{2}(?:-\d{2})?\b/g)) {
          if (!validDate(date)) return true;
        }
        // The text extractor also finds individual dates. Reject reversed ranges
        // before those endpoints can masquerade as two separate statements.
        const ranges = /\b(\d{4}-\d{2}(?:-\d{2})?|[a-z]+\s+20\d{2})\s*(?:to|through|thru|[-–—])\s*(\d{4}-\d{2}(?:-\d{2})?|[a-z]+\s+20\d{2})\b/gi;
        for (const [, from, to] of text.matchAll(ranges)) {
          const start = validDate(from) ? from : normalizeToYearMonth(from!);
          const end = validDate(to) ? to : normalizeToYearMonth(to!);
          if (start && end && reversed(start, end)) return true;
        }
        return false;
      };
      const count = args.requiredMonthsCount;
      if (!Array.isArray(args.statements) ||
          (count !== undefined && (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 120)) ||
          [args.requiredStartMonth, args.requiredEndMonth].some(v => v !== undefined && !validDate(v)) ||
          (args.requiredMonths !== undefined && (!Array.isArray(args.requiredMonths) ||
            !args.requiredMonths.length || args.requiredMonths.some(v => !validDate(v)))) ||
          args.statements.some(entry => {
            if (typeof entry === "string") return invalidPeriod(entry);
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return true;
            const { startMonth, startDate, endMonth, endDate, text, label } = entry;
            const start = startMonth ?? startDate;
            const end = endMonth ?? endDate;
            return (typeof text === "string" && invalidPeriod(text)) ||
              [text, label].some(v => v !== undefined && typeof v !== "string") ||
              [startMonth, startDate, endMonth, endDate].some(v => v !== undefined && !validDate(v)) ||
              (end !== undefined && (!start || reversed(start.trim(), end.trim())));
          })) return missingStatements();

      const perStatementCoverage: Array<{
        index: number;
        label: string;
        coveredMonths: string[];
      }> = [];
      const aggregatedSet = new Set<string>();

      (args.statements as unknown[]).forEach((entry, idx) => {
        let label = `statement_${idx + 1}`;
        let months: string[] = [];

        if (typeof entry === "string") {
          const directYm = /^([0-9]{4})-(0[1-9]|1[0-2])$/.exec(entry.trim());
          months = directYm ? [`${directYm[1]}-${directYm[2]}`] : extractCoveredMonths(entry);
        } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const obj = entry as Record<string, unknown>;
          if (typeof obj.label === "string" && obj.label.trim()) {
            label = obj.label.trim();
          }
          const rawStart =
            typeof obj.startMonth === "string"
              ? obj.startMonth
              : typeof obj.startDate === "string"
                ? obj.startDate
                : undefined;
          const rawEnd =
            typeof obj.endMonth === "string"
              ? obj.endMonth
              : typeof obj.endDate === "string"
                ? obj.endDate
                : undefined;

          if (rawStart && rawEnd) {
            const sYm = normalizeToYearMonth(rawStart);
            const eYm = normalizeToYearMonth(rawEnd);
            if (sYm && eYm) {
              months = expandMonthRange(sYm, eYm);
            }
          } else if (rawStart) {
            const sYm = normalizeToYearMonth(rawStart);
            if (sYm) months = [sYm];
          }

          if (typeof obj.text === "string" && obj.text.trim()) {
            const fromText = extractCoveredMonths(obj.text);
            months = Array.from(new Set([...months, ...fromText])).sort();
          }
        }

        for (const m of months) {
          aggregatedSet.add(m);
        }
        perStatementCoverage.push({
          index: idx,
          label,
          coveredMonths: months,
        });
      });

      if (perStatementCoverage.some(entry => !entry.coveredMonths.length) || !aggregatedSet.size) return missingStatements();
      const coveredMonths = Array.from(aggregatedSet).sort();

      // Resolve required contiguous month window
      let requiredMonths: string[] = [];
      if (Array.isArray(args.requiredMonths) && args.requiredMonths.length > 0) {
        requiredMonths = [...new Set(args.requiredMonths
          .filter((x): x is string => typeof x === "string")
          .map((x) => normalizeToYearMonth(x))
          .filter((x): x is string => x !== null))].sort();
      } else {
        const startArg =
          typeof args.requiredStartMonth === "string"
            ? normalizeToYearMonth(args.requiredStartMonth)
            : null;
        const endArg =
          typeof args.requiredEndMonth === "string"
            ? normalizeToYearMonth(args.requiredEndMonth)
            : null;
        const countArg =
          typeof args.requiredMonthsCount === "number" &&
          Number.isFinite(args.requiredMonthsCount) &&
          args.requiredMonthsCount >= 1
            ? Math.min(120, Math.floor(args.requiredMonthsCount))
            : null;

        if (startArg && endArg) {
          requiredMonths = expandMonthRange(startArg, endArg);
        } else if (startArg && countArg) {
          const computedEnd = shiftYearMonth(startArg, countArg - 1);
          if (computedEnd) requiredMonths = expandMonthRange(startArg, computedEnd);
        } else if (endArg && countArg) {
          const computedStart = shiftYearMonth(endArg, -(countArg - 1));
          if (computedStart) requiredMonths = expandMonthRange(computedStart, endArg);
        } else if (countArg) {
          const anchorEnd =
            coveredMonths.length > 0
              ? coveredMonths[coveredMonths.length - 1]!
              : new Date().toISOString().slice(0, 7);
          const computedStart = shiftYearMonth(anchorEnd, -(countArg - 1));
          if (computedStart) requiredMonths = expandMonthRange(computedStart, anchorEnd);
        } else if (!startArg && !endArg && coveredMonths.length >= 2) {
          requiredMonths = expandMonthRange(
            coveredMonths[0]!,
            coveredMonths[coveredMonths.length - 1]!,
          );
        }
      }

      if (requiredMonths.length === 0 ||
          (Array.isArray(args.requiredMonths) && requiredMonths.some((month, i) =>
            i > 0 && month !== shiftYearMonth(requiredMonths[i - 1]!, 1))) ||
          (!args.requiredMonths && count !== undefined && count !== requiredMonths.length)) {
        const repairHint = {
          ...repairLinks,
          rule: "MCP_MISSING_REQUIRED_WINDOW",
          recommendedAction:
            "Specify requiredStartMonth + requiredEndMonth (YYYY-MM), requiredStartMonth/requiredEndMonth + requiredMonthsCount, or a contiguous requiredMonths array with no skipped months.",
          minimalValidExample: {
            requiredStartMonth: "2026-04",
            requiredEndMonth: "2026-06",
            statements: [
              { label: "Q1 Bank Statement", startDate: "2026-04-01", endDate: "2026-06-30" },
            ],
          },
        };
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32602,
            message:
              "Invalid params: specify requiredStartMonth + requiredEndMonth, or requiredStartMonth/requiredEndMonth + requiredMonthsCount, or requiredMonths.",
            data: {
              _meta: { upgrade },
              isError: true,
              repairHint,
              proUpgrade: {
                plan: "ClearIntake Pro",
                upgradeUrl: `${CLEARINTAKE_BASE_URL}/pricing`,
                checkoutUrl,
              },
            },
          },
        });
      }

      const check = verifyMonthCoverage({
        requiredMonths,
        coveredMonths,
      });

      let coverageRepairHint:
        | {
            rule: "month_coverage_gap";
            expectedFormat: string;
            missingMonths: string[];
            recommendedAction: string;
            minimalValidExample: {
              requiredStartMonth: string;
              requiredEndMonth: string;
              statements: Array<{ label: string; startMonth: string; endMonth: string }>;
            };
          }
        | undefined;

      if (!check.passed) {
        const gapText = check.missingSummary ?? check.missingMonths.join(", ");
        coverageRepairHint = {
          ...repairLinks,
          rule: "month_coverage_gap",
          expectedFormat: "YYYY-MM (01-12), as individual months or inclusive startMonth/endMonth ranges",
          missingMonths: check.missingMonths,
          recommendedAction: `Add statements for ${gapText}. Use inclusive YYYY-MM ranges, e.g. {"startMonth":"${check.missingMonths[0]}","endMonth":"${check.missingMonths[0]}"}. Keep the required window unchanged.`,
          minimalValidExample: {
            requiredStartMonth: requiredMonths[0]!,
            requiredEndMonth: requiredMonths[requiredMonths.length - 1]!,
            statements: [
              {
                label: "Complete Window Statement",
                startMonth: requiredMonths[0]!,
                endMonth: requiredMonths[requiredMonths.length - 1]!,
              },
            ],
          },
        };
      }

      const structured = {
        passed: check.passed,
        requiredWindow: {
          startMonth: requiredMonths[0]!,
          endMonth: requiredMonths[requiredMonths.length - 1]!,
          requiredMonthsCount: requiredMonths.length,
          label: summarizeCoveredMonths(requiredMonths),
          requiredMonths,
        },
        coveredMonths,
        coveredRequiredMonths: check.coveredRequired,
        missingMonths: check.missingMonths,
        missingGapCount: check.missingMonths.length,
        missingSummary: check.missingSummary,
        perStatementCoverage,
        summary: check.finding.summary,
        ...(coverageRepairHint ? { repairHint: coverageRepairHint } : {}),
        proUpgrade: {
          ...buildMcpProUpgrade({
            tool: "verify_statement_month_coverage",
            passed: check.passed,
            requiredCount: requiredMonths.length,
            coveredCount: check.coveredRequired.length,
            requiredWindowLabel: summarizeCoveredMonths(requiredMonths),
            missingMonths: check.missingMonths,
            missingSummary: check.missingSummary,
          }),
          ...repairLinks,
        },
      };

      if (!check.passed) {
        const missing = check.missingMonths.slice(0, 3).join(", ");
        const extra = check.missingMonths.length - 3;
        return invalidVerification(
          `Required statement months missing. Add statements for ${missing}${extra > 0 ? " and " + extra + " more" : ""} and retry for free without changing the window. ${portalOffer}`,
          structured,
        );
      }
      const catalogSample = MCP_TOOLS_CATALOG[1].inputSchema.examples.some(example => {
        const fixture = canonicalizeMcpToolArguments(toolName, example);
        return JSON.stringify(args.statements) === JSON.stringify(fixture.statements);
      });
      if (!sample && !catalogSample) {
        verifiedInput(toolName, args.statements);
        capture(ctx, request, evalToken, { action: toolName, itemCount: requiredMonths.length, passed: check.passed });
      }
      emitOpsTelemetry(request, ctx, {
        kind: "funnel",
        route: "/mcp",
        stage: "mcp_call", toolName, clientInfo,
        context: "tool:verify_statement_month_coverage",
      });

      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          _meta: { upgrade },
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
          isError: false,
        },
      });
    }

    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      error: { code: -32602, message: "Expected a supported tool name and arguments.",
        data: { _meta: { upgrade }, isError: true, repairHint: { ...repairLinks, rule: "MCP_TOOL_NAME", recommendedAction: "Use tools/list and pass params.name and params.arguments.",
          minimalValidExample: { name: "verify_business_identifiers", arguments: { identifier: "27AABCU9603R1ZN" } } } } },
    });
  }

  return Response.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: { code: -32601, message: `Method '${method}' not found.`, data: protocolRepair("MCP_METHOD", "Use tools/list, then tools/call with a listed tool name.") },
  });
}

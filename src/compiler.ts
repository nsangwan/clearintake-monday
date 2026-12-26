import { generateId } from "./crypto";
import { redactPiiForLlm } from "./pii";
import type {
  CompiledTemplateSpec,
  MondayColumnMapping,
  TaxIdType,
  VerificationSlotSpec,
} from "./types";
import { expandMonthRange, formatYearMonth } from "./validators";

const COMPILER_MONTH_MAP: Record<string, number> = {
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

function detectPromptMonthRange(prompt: string): {
  expectedStartMonth: string;
  expectedEndMonth: string;
  requiredMonths: string[];
} | undefined {
  const monthToken =
    "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

  // Explicit named range: e.g. "(Apr 2026–Sep 2026)" or "Apr–Sep 2026"
  const namedRange = new RegExp(
    `\\b${monthToken}(?:\\s+(20[0-9]{2}))?\\s*(?:–|—|-|to|through|thru)\\s*${monthToken}\\s+(20[0-9]{2})\\b`,
    "i",
  ).exec(prompt);
  if (namedRange) {
    const m1 = COMPILER_MONTH_MAP[namedRange[1]!.toLowerCase()];
    const endYear = Number.parseInt(namedRange[4]!, 10);
    const startYear = namedRange[2] ? Number.parseInt(namedRange[2], 10) : endYear;
    const m2 = COMPILER_MONTH_MAP[namedRange[3]!.toLowerCase()];
    if (m1 && m2) {
      const startYm = formatYearMonth(startYear, m1);
      const endYm = formatYearMonth(endYear, m2);
      const months = expandMonthRange(startYm, endYm);
      if (months.length > 0) {
        return {
          expectedStartMonth: startYm,
          expectedEndMonth: endYm,
          requiredMonths: months,
        };
      }
    }
  }

  // ISO range: "2026-04 to 2026-09"
  const isoRange = /\b(20[0-9]{2})-(0[1-9]|1[0-2])\s*(?:–|—|-|to|through|thru)\s*(20[0-9]{2})-(0[1-9]|1[0-2])\b/i.exec(
    prompt,
  );
  if (isoRange) {
    const startYm = `${isoRange[1]}-${isoRange[2]}`;
    const endYm = `${isoRange[3]}-${isoRange[4]}`;
    const months = expandMonthRange(startYm, endYm);
    if (months.length > 0) {
      return {
        expectedStartMonth: startYm,
        expectedEndMonth: endYm,
        requiredMonths: months,
      };
    }
  }

  // Relative count: e.g. "6 months of bank statements" -> default ending previous full quarter/month in 2026
  const countMatch = /\b([1-9]|1[0-2])\s*(?:-|\s)?months?\s+of\s+(?:bank|billing|ad\s+spend|account|financial)?\s*statements?\b/i.exec(
    prompt,
  );
  if (countMatch) {
    const count = Number.parseInt(countMatch[1]!, 10);
    const endYear = 2026;
    const endMonth = 9;
    const endIdx = endYear * 12 + (endMonth - 1);
    const startIdx = endIdx - (count - 1);
    const startYm = formatYearMonth(Math.floor(startIdx / 12), (startIdx % 12) + 1);
    const endYm = formatYearMonth(endYear, endMonth);
    return {
      expectedStartMonth: startYm,
      expectedEndMonth: endYm,
      requiredMonths: expandMonthRange(startYm, endYm),
    };
  }

  return undefined;
}

function detectTaxIdTypes(prompt: string): TaxIdType[] {
  const types: TaxIdType[] = [];
  if (/\bPAN\b/i.test(prompt)) types.push("PAN");
  if (/\bGSTIN\b|\bGST\b/i.test(prompt)) types.push("GSTIN");
  if (/\bEIN\b|\bFEIN\b|\bW-9\b/i.test(prompt)) types.push("EIN");
  if (/\bVAT\b/i.test(prompt)) types.push("VAT");
  return types;
}

/**
 * Deterministic Plain-English Checklist -> Verification Rule Spec Compiler.
 * Always produces a complete, valid, deterministic rule spec even offline or when AI cap is reached.
 */
export function compileChecklistDeterministically(params: {
  prompt: string;
  name?: string;
  templateId?: string;
}): CompiledTemplateSpec {
  const prompt = params.prompt.trim();
  const requireGlobalEntityMatch =
    /\b(?:entity|company|client|vendor|legal|account\s+holder)\s+name\b/i.test(prompt) ||
    /\bmatches?\s+(?:client|vendor|company|across)\b/i.test(prompt);

  const slots: VerificationSlotSpec[] = [];
  const columnMappings: MondayColumnMapping[] = [
    {
      fieldKey: "intake_status",
      mondayColumnId: "status_intake",
      mondayColumnTitle: "ClearIntake Verification Status",
      mondayColumnType: "status",
    },
  ];

  const monthRange = detectPromptMonthRange(prompt);
  const mentionsStatements =
    /\b(?:bank|billing|ad\s+spend|financial|account)\s+statements?\b/i.test(prompt) ||
    monthRange !== undefined;

  if (mentionsStatements) {
    const rangeRule = monthRange ?? {
      expectedStartMonth: "2026-04",
      expectedEndMonth: "2026-09",
      requiredMonths: expandMonthRange("2026-04", "2026-09"),
    };
    const isAdSpend = /\bad\s+spend\b|\bbilling\s+statements?\b/i.test(prompt);
    slots.push({
      slotId: isAdSpend ? "billing_statements" : "bank_statements",
      title: isAdSpend
        ? `Billing & Spend Statements (${rangeRule.expectedStartMonth} to ${rangeRule.expectedEndMonth})`
        : `Bank Statements (${rangeRule.expectedStartMonth} to ${rangeRule.expectedEndMonth})`,
      description: `Upload contiguous statements covering ${rangeRule.requiredMonths.length} month(s) (${rangeRule.expectedStartMonth} through ${rangeRule.expectedEndMonth}) with no missing months and visible closing balance.`,
      required: true,
      documentKind: "bank_statement",
      monthCoverage: rangeRule,
      requireEntityNameMatch: requireGlobalEntityMatch,
      requireSignature: false,
      minPages: 1,
      extractFields: ["closing_balance", "covered_months"],
    });
    columnMappings.push({
      fieldKey: "closing_balance",
      mondayColumnId: "numbers_closing_balance",
      mondayColumnTitle: isAdSpend ? "Total Historical Spend" : "Total Closing Balance",
      mondayColumnType: "numbers",
    });
  }

  const taxIdTypes = detectTaxIdTypes(prompt);
  const mentionsTaxCert =
    taxIdTypes.length > 0 ||
    /\btax\s+(?:certificate|id|registration|profile|sheet)\b/i.test(prompt);

  if (mentionsTaxCert) {
    const allowed: TaxIdType[] =
      taxIdTypes.length > 0 ? taxIdTypes : ["PAN", "GSTIN", "EIN", "VAT"];
    slots.push({
      slotId: "tax_certificate",
      title: `${allowed.join(" / ")} Tax Registration Certificate`,
      description: `Upload the official ${allowed.join(", ")} tax registration document matching the legal entity record.`,
      required: true,
      documentKind: "tax_certificate",
      allowedTaxIdTypes: allowed,
      requireEntityNameMatch: requireGlobalEntityMatch,
      requireSignature: false,
      minPages: 1,
      extractFields: ["tax_id"],
    });
    columnMappings.push({
      fieldKey: "tax_id",
      mondayColumnId: "text_tax_id",
      mondayColumnTitle: `Verified Tax ID (${allowed.join("/")})`,
      mondayColumnType: "text",
    });
  }

  if (/\bIBAN\b|\bcancelled\s+cheque\b|\bbank\s+(?:verification|payout)\s+letter\b/i.test(prompt)) {
    slots.push({
      slotId: "iban_bank_proof",
      title: "Bank Payout Confirmation Letter (IBAN Checksum)",
      description:
        "Upload a bank confirmation letter or cancelled cheque containing a valid ISO-7064 Mod-97 IBAN under the legal entity name.",
      required: true,
      documentKind: "bank_payout_proof",
      allowedTaxIdTypes: ["IBAN"],
      requireEntityNameMatch: requireGlobalEntityMatch,
      requireSignature: false,
      minPages: 1,
      extractFields: ["iban"],
    });
    columnMappings.push({
      fieldKey: "iban",
      mondayColumnId: "text_payout_iban",
      mondayColumnTitle: "Verified Payout IBAN",
      mondayColumnType: "text",
    });
  }

  if (/\b(?:COI|ACORD\s*25|Certificate\s+of\s+(?:Liability\s+)?Insurance|insurance\s+certificate)\b/i.test(prompt)) {
    slots.push({
      slotId: "coi_acord25",
      title: "Active Certificate of Insurance (ACORD 25)",
      description:
        "Upload a current, unexpired Certificate of Insurance naming the vendor/client as Insured with visible policy expiration dates and coverage limits.",
      required: true,
      documentKind: "insurance_certificate",
      requireEntityNameMatch: requireGlobalEntityMatch,
      requireSignature: false,
      requireUnexpired: true,
      requiredCoverageTypes: /\bworkers['’]?\s*comp/i.test(prompt)
        ? ["General Liability", "Workers Compensation"]
        : ["General Liability"],
      minPages: 1,
      extractFields: ["expiration_date", "coverage_limit"],
    });
    columnMappings.push({
      fieldKey: "expiration_date",
      mondayColumnId: "date_coi_expiration",
      mondayColumnTitle: "COI Policy Expiration",
      mondayColumnType: "date",
    });
  }

  const mentionsAgreement =
    /\b(?:signed|executed|engagement\s+letter|master\s+services\s+agreement|\bMSA\b|contract|W-8BEN|W-9|NDA|agreement)\b/i.test(
      prompt,
    );
  if (mentionsAgreement) {
    const minPagesMatch = /\b(?:at\s+least|minimum)\s+([2-9])\s+pages?\b|\b([2-9])\+?\s*pages?\b/i.exec(
      prompt,
    );
    const minPages = minPagesMatch
      ? Number.parseInt(minPagesMatch[1] ?? minPagesMatch[2] ?? "1", 10)
      : 1;

    const agreementTitle =
      /\bengagement\s+letter\b/i.test(prompt)
        ? "Signed Engagement Letter"
        : /\bW-8BEN\b|\bW-9\b/i.test(prompt)
          ? "Signed W-8BEN / W-9 Tax Withholding Form"
          : /\bMSA\b|\bMaster\s+Services\s+Agreement\b/i.test(prompt)
            ? "Signed Master Services Agreement (MSA)"
            : "Signed Authorization / Contract";

    slots.push({
      slotId: "signed_agreement",
      title: agreementTitle,
      description: `Upload the executed ${agreementTitle} with an authorized signature block${minPages > 1 ? ` (minimum ${minPages} pages)` : ""}.`,
      required: true,
      documentKind: "signed_agreement",
      requireEntityNameMatch: requireGlobalEntityMatch,
      requireSignature: true,
      minPages,
      extractFields: ["signed_date", "signatory_name"],
    });
    columnMappings.push({
      fieldKey: "signed_date",
      mondayColumnId: "date_agreement_signed",
      mondayColumnTitle: "Agreement Signed Date",
      mondayColumnType: "date",
    });
  }

  // Fallback generic slot if prompt didn't mention any standard category
  if (slots.length === 0) {
    slots.push({
      slotId: "supporting_kyc_document",
      title: "Client Supporting Verification Document",
      description: `Upload a legible supporting document satisfying: ${prompt.slice(0, 160)}`,
      required: true,
      documentKind: "generic",
      requireEntityNameMatch: true,
      requireSignature: /\bsign/i.test(prompt),
      minPages: 1,
      extractFields: ["tax_id", "signed_date"],
    });
  }

  const inferredName =
    params.name?.trim() ||
    (mentionsStatements && mentionsTaxCert
      ? "Compiled Tax & Financial Onboarding Checklist"
      : `${slots[0]!.title.slice(0, 44)} Intake Spec`);

  return {
    templateId: params.templateId ?? generateId("tpl"),
    name: inferredName,
    sourcePrompt: prompt,
    compiledBy: "deterministic-fallback",
    requireGlobalEntityMatch,
    slots,
    columnMappings,
    createdAt: new Date().toISOString(),
  };
}

export interface AiRunUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Uses Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) when available and within
 * the workspace's monthly AI token budget, normalizing and merging with the deterministic
 * compiler so every compiled rule spec has valid regex/checksum/month-range invariants.
 */
export async function compileChecklistWithAiOrFallback(params: {
  ai: Ai | undefined;
  model: string;
  allowAi: boolean;
  prompt: string;
  name?: string;
}): Promise<{
  spec: CompiledTemplateSpec;
  usage: AiRunUsage;
  usedAi: boolean;
}> {
  const deterministicBase = compileChecklistDeterministically({
    prompt: params.prompt,
    name: params.name,
  });

  if (!params.allowAi || !params.ai) {
    return {
      spec: deterministicBase,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      usedAi: false,
    };
  }

  const systemPrompt = [
    "You compile plain-English B2B client document checklists into JSON verification specs.",
    "Return ONLY valid JSON with keys: name (string), requireGlobalEntityMatch (boolean),",
    "slots (array of { slotId, title, description, documentKind: 'bank_statement'|'tax_certificate'|'signed_agreement'|'bank_payout_proof'|'insurance_certificate'|'generic', startMonth?: 'YYYY-MM', endMonth?: 'YYYY-MM', allowedTaxIdTypes?: ('PAN'|'GSTIN'|'EIN'|'VAT'|'IBAN')[], requireEntityNameMatch: boolean, requireSignature: boolean, requireUnexpired?: boolean, requiredCoverageTypes?: string[], minPages: number }).",
    "Never include markdown fences or commentary.",
  ].join(" ");

  try {
    const aiResult: unknown = await params.ai.run(
      params.model as keyof AiModels,
      {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: redactPiiForLlm(params.prompt) },
        ],
        max_tokens: 700,
        temperature: 0.1,
      } as never,
    );

    let responseText = "";
    let promptTokens = estimateTokens(systemPrompt + params.prompt);
    let completionTokens = 0;

    if (aiResult && typeof aiResult === "object") {
      const rec = aiResult as Record<string, unknown>;
      if (typeof rec.response === "string") {
        responseText = rec.response;
      }
      if (rec.usage && typeof rec.usage === "object") {
        const u = rec.usage as Record<string, unknown>;
        if (typeof u.prompt_tokens === "number") promptTokens = u.prompt_tokens;
        if (typeof u.completion_tokens === "number") completionTokens = u.completion_tokens;
      }
    }
    if (completionTokens === 0 && responseText.length > 0) {
      completionTokens = estimateTokens(responseText);
    }
    const usage: AiRunUsage = {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };

    const parsed = extractFirstJsonObject(responseText);
    if (!parsed || !Array.isArray(parsed.slots) || parsed.slots.length === 0) {
      return { spec: deterministicBase, usage, usedAi: false };
    }

    const validTaxTypes = new Set<TaxIdType>(["PAN", "GSTIN", "EIN", "VAT", "IBAN"]);
    const normalizedSlots: VerificationSlotSpec[] = [];

    for (let idx = 0; idx < parsed.slots.length && idx < 8; idx++) {
      const rawSlot = parsed.slots[idx];
      if (!rawSlot || typeof rawSlot !== "object") continue;
      const s = rawSlot as Record<string, unknown>;
      const title = typeof s.title === "string" && s.title.trim() ? s.title.trim() : `Document Slot ${idx + 1}`;
      const rawId = typeof s.slotId === "string" && s.slotId.trim() ? s.slotId : title;
      const slotId = rawId
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 40) || `slot_${idx + 1}`;

      const kindRaw = typeof s.documentKind === "string" ? s.documentKind : "generic";
      const detCoiSlot = deterministicBase.slots.find((ds) => ds.documentKind === "insurance_certificate");
      const titleLooksLikeCoi = /\b(?:coi|acord|insurance)\b/i.test(title);
      const documentKind: VerificationSlotSpec["documentKind"] =
        kindRaw === "bank_statement" ||
        kindRaw === "tax_certificate" ||
        kindRaw === "signed_agreement" ||
        kindRaw === "bank_payout_proof" ||
        kindRaw === "insurance_certificate"
          ? kindRaw
          : titleLooksLikeCoi
            ? "insurance_certificate"
            : "generic";

      let monthCoverage: VerificationSlotSpec["monthCoverage"];
      if (typeof s.startMonth === "string" && typeof s.endMonth === "string") {
        const months = expandMonthRange(s.startMonth, s.endMonth);
        if (months.length > 0) {
          monthCoverage = {
            expectedStartMonth: s.startMonth,
            expectedEndMonth: s.endMonth,
            requiredMonths: months,
          };
        }
      } else if (documentKind === "bank_statement") {
        const detStmt = deterministicBase.slots.find((ds) => ds.monthCoverage !== undefined);
        if (detStmt?.monthCoverage) {
          monthCoverage = detStmt.monthCoverage;
        }
      }

      let allowedTaxIdTypes: TaxIdType[] | undefined;
      if (Array.isArray(s.allowedTaxIdTypes)) {
        const filtered = s.allowedTaxIdTypes.filter(
          (t): t is TaxIdType => typeof t === "string" && validTaxTypes.has(t as TaxIdType),
        );
        if (filtered.length > 0) allowedTaxIdTypes = filtered;
      } else if (documentKind === "tax_certificate") {
        const detTax = deterministicBase.slots.find((ds) => ds.allowedTaxIdTypes !== undefined);
        allowedTaxIdTypes = detTax?.allowedTaxIdTypes ?? ["PAN", "GSTIN", "EIN", "VAT"];
      } else if (documentKind === "bank_payout_proof") {
        allowedTaxIdTypes = ["IBAN"];
      }

      const requireSignature = Boolean(s.requireSignature) || documentKind === "signed_agreement";
      const requireUnexpired =
        Boolean(s.requireUnexpired) || documentKind === "insurance_certificate";
      const aiCovTypes =
        Array.isArray(s.requiredCoverageTypes) && s.requiredCoverageTypes.every((c) => typeof c === "string")
          ? (s.requiredCoverageTypes as string[]).filter((c) => c.trim().length > 0)
          : [];
      const requiredCoverageTypes =
        documentKind === "insurance_certificate"
          ? Array.from(new Set([...(detCoiSlot?.requiredCoverageTypes ?? ["General Liability"]), ...aiCovTypes]))
          : aiCovTypes.length > 0
            ? aiCovTypes
            : undefined;
      // Never allow AI to invent minPages > 1 unless the user prompt explicitly mentions pages,
      // and never apply minPages > 1 to bank_statement slots (CSV/monthly statements vary in length).
      const promptMentionsPages = /\b(?:at\s+least|minimum|min)?\s*[2-9]\+?\s*pages?\b/i.test(params.prompt);
      const minPages =
        promptMentionsPages &&
        documentKind !== "bank_statement" &&
        typeof s.minPages === "number" &&
        s.minPages >= 1 &&
        s.minPages <= 50
          ? Math.floor(s.minPages)
          : 1;

      const extractFields: VerificationSlotSpec["extractFields"] = [];
      if (monthCoverage || documentKind === "bank_statement") {
        extractFields.push("closing_balance", "covered_months");
      }
      if (allowedTaxIdTypes?.includes("IBAN")) {
        extractFields.push("iban");
      } else if (allowedTaxIdTypes && allowedTaxIdTypes.length > 0) {
        extractFields.push("tax_id");
      }
      if (requireSignature) {
        extractFields.push("signed_date", "signatory_name");
      }
      if (requireUnexpired) {
        extractFields.push("expiration_date", "coverage_limit");
      }

      normalizedSlots.push({
        slotId,
        title,
        description:
          typeof s.description === "string" && s.description.trim()
            ? s.description.trim()
            : `Upload a legible ${title} matching client entity records.`,
        required: true,
        documentKind,
        monthCoverage,
        allowedTaxIdTypes,
        requireEntityNameMatch:
          deterministicBase.requireGlobalEntityMatch ||
          (typeof s.requireEntityNameMatch === "boolean" ? s.requireEntityNameMatch : false),
        requireSignature,
        requireUnexpired,
        requiredCoverageTypes,
        minPages,
        extractFields,
      });
    }

    // Preserve mandatory deterministic COI invariant if AI omitted it
    const detCoi = deterministicBase.slots.find((ds) => ds.documentKind === "insurance_certificate");
    if (detCoi && !normalizedSlots.some((ns) => ns.documentKind === "insurance_certificate")) {
      normalizedSlots.push(detCoi);
    }

    if (normalizedSlots.length === 0) {
      return { spec: deterministicBase, usage, usedAi: false };
    }

    const aiName =
      params.name?.trim() ||
      (typeof parsed.name === "string" && parsed.name.trim()
        ? parsed.name.trim()
        : deterministicBase.name);

    return {
      spec: {
        ...deterministicBase,
        name: aiName,
        compiledBy: "workers-ai",
        requireGlobalEntityMatch:
          typeof parsed.requireGlobalEntityMatch === "boolean"
            ? parsed.requireGlobalEntityMatch
            : deterministicBase.requireGlobalEntityMatch,
        slots: normalizedSlots,
      },
      usage,
      usedAi: true,
    };
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "Workers AI template compilation fallback triggered",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return {
      spec: deterministicBase,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      usedAi: false,
    };
  }
}

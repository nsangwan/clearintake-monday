import { describe, expect, it } from "vitest";
import {
  compileChecklistDeterministically,
  compileChecklistWithAiOrFallback,
} from "../src/compiler";
import {
  parsePortalTokenRouting,
  signPortalToken,
  verifyHmacSha256Hex,
  verifyPortalTokenSignature,
} from "../src/crypto";
import { buildMondaySyncMutations, consolidateVerifiedFields } from "../src/monday";
import { DEMO_TEMPLATES } from "../src/templates";
import type { PortalSlotState } from "../src/types";
import {
  buildCanonicalFilename,
  computeGstinCheckChar,
  estimatePageCount,
  evaluateDocumentAgainstSlot,
  expandMonthRange,
  extractAndValidateTaxIds,
  extractClosingBalance,
  extractCoveredMonths,
  summarizeMissingMonths,
  validateEIN,
  validateGSTIN,
  validateIBAN,
  validatePAN,
  validateVAT,
  verifyEntityNameMatch,
  verifyLegibility,
  verifyMonthCoverage,
  verifySignature,
} from "../src/validators";

describe("Contiguous Date-Month Coverage Verification", () => {
  it("expands contiguous YYYY-MM month windows across same-year and cross-year boundaries", () => {
    expect(expandMonthRange("2026-04", "2026-09")).toEqual([
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
    ]);
    expect(expandMonthRange("2025-11", "2026-02")).toEqual([
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
    ]);
  });

  it("extracts covered months from named period headers, ISO date ranges, and MM/YYYY rows", () => {
    const q1Text = `
      HDFC BANK CORPORATE STATEMENT
      Statement Period: 01 Apr 2026 to 30 Jun 2026
      2026-04-10 Opening Cr
    `;
    expect(extractCoveredMonths(q1Text)).toEqual(["2026-04", "2026-05", "2026-06"]);

    const mixedText = "Billing cycle 2026-07-01 through 2026-08-31 plus invoice 09/2026";
    expect(extractCoveredMonths(mixedText)).toEqual(["2026-07", "2026-08", "2026-09"]);
  });

  it("detects exact missing contiguous range 'Jul–Sep 2026 missing' when only Apr–Jun 2026 is uploaded", () => {
    const required = expandMonthRange("2026-04", "2026-09");
    const res = verifyMonthCoverage({
      requiredMonths: required,
      coveredMonths: ["2026-04", "2026-05", "2026-06"],
    });
    expect(res.passed).toBe(false);
    expect(res.missingMonths).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect(res.missingSummary).toBe("Jul–Sep 2026 missing");
    expect(res.finding.summary).toContain("Jul–Sep 2026 missing");
  });

  it("summarizes disjoint multi-gap missing months accurately", () => {
    expect(summarizeMissingMonths(["2026-06", "2026-09"])).toBe("Jun 2026 and Sep 2026 missing");
    expect(summarizeMissingMonths(["2025-12", "2026-01", "2026-04"])).toBe(
      "Dec 2025–Jan 2026 and Apr 2026 missing",
    );
  });

  it("passes month coverage once complementary multi-file uploads cover all 6 contiguous months", () => {
    const slot = DEMO_TEMPLATES[0]!.slots[0]!;
    const q1Eval = evaluateDocumentAgainstSlot({
      slot,
      text: "Account Holder: Acme Logistics Pvt Ltd\nStatement Period: Apr 2026 – Jun 2026\nClosing Balance: INR 450,000.00",
      expectedEntityName: "Acme Logistics Pvt Ltd",
      priorSlotCoveredMonths: [],
    });
    expect(q1Eval.passedSingleDocChecks).toBe(false);

    const q2Eval = evaluateDocumentAgainstSlot({
      slot,
      text: "Account Holder: Acme Logistics Pvt Ltd\nStatement Period: Jul 2026 – Sep 2026\nClosing Balance: INR 910,250.50",
      expectedEntityName: "Acme Logistics Pvt Ltd",
      priorSlotCoveredMonths: q1Eval.extracted.coveredMonths,
    });
    expect(q2Eval.passedSingleDocChecks).toBe(true);
    expect(q2Eval.extracted.closingBalance).toBe(910250.5);
    expect(q2Eval.extracted.currency).toBe("INR");
  });
});

describe("Deterministic Tax ID & IBAN Checksum Validators", () => {
  it("validates Indian PAN structure and taxpayer status character", () => {
    expect(validatePAN("AABCA4829K").valid).toBe(true);
    expect(validatePAN("AAFPZ1234D").valid).toBe(true);
    // 'X' is not a valid 4th-char PAN taxpayer status code
    const badStatus = validatePAN("AABXA4829K");
    expect(badStatus.valid).toBe(false);
    expect(badStatus.reason).toContain("4th character");
    // 0000 serial rejected
    expect(validatePAN("AABCA0000K").valid).toBe(false);
  });

  it("normalizes GSTIN separators without accepting punctuation or changing the check character", () => {
    const prefix = " \t27-aab\u200bcu 96\u200c03r\u200d1\u2060z";
    expect(validateGSTIN(prefix + "n\n")).toMatchObject({ valid: true, normalized: "27AABCU9603R1ZN" });
    expect(validateGSTIN(prefix + "m").reason).toContain("checksum mismatch");
    expect(validateGSTIN("27.AABCU9603R1ZN").valid).toBe(false);
  });

  it("verifies Indian GSTIN 15-character structure and official Mod-36 checksum", () => {
    const prefix14 = "27AABCA4829K1Z";
    const checkChar = computeGstinCheckChar(prefix14);
    const validGstin = `${prefix14}${checkChar}`;
    const ok = validateGSTIN(validGstin);
    expect(ok.valid).toBe(true);
    expect(ok.normalized).toBe(validGstin);

    const wrongChar = checkChar === "5" ? "6" : "5";
    const badChecksum = validateGSTIN(`${prefix14}${wrongChar}`);
    expect(badChecksum.valid).toBe(false);
    expect(badChecksum.reason).toContain("Mod-36 checksum mismatch");

    const badState = validateGSTIN(`98AABCA4829K1Z${checkChar}`);
    expect(badState.valid).toBe(false);
    expect(badState.reason).toContain("state prefix");
  });

  it("validates US IRS EIN prefixes and rejects unassigned campus prefixes or zero serials", () => {
    expect(validateEIN("12-3456789").valid).toBe(true);
    expect(validateEIN("942817462").normalized).toBe("94-2817462");
    expect(validateEIN("07-1234567").valid).toBe(false);
    expect(validateEIN("00-1234567").valid).toBe(false);
    expect(validateEIN("12-0000000").valid).toBe(false);
  });

  it("validates EU/UK VAT formats and mathematical Mod-97 / Luhn checksums", () => {
    // Belgian Mod-97: 97 - (04030192 % 97) = 97 - 36 = 61
    expect(validateVAT("BE0403019261").valid).toBe(true);
    expect(validateVAT("BE0403019262").valid).toBe(false);

    // French Mod-97: siren = 303265045 -> (12 + 3 * (303265045 % 97)) % 97 = 40
    expect(validateVAT("FR40303265045").valid).toBe(true);
    expect(validateVAT("FR41303265045").valid).toBe(false);

    // Italian Luhn 11-digit VAT
    expect(validateVAT("IT00743110157").valid).toBe(true);
    expect(validateVAT("IT00743110158").valid).toBe(false);

    // German 9-digit VAT
    expect(validateVAT("DE123456789").valid).toBe(true);
  });

  it("validates ISO-7064 Mod-97-10 IBANs across countries and catches tampered digits", () => {
    expect(validateIBAN("DE89 3704 0044 0532 0130 00").valid).toBe(true);
    expect(validateIBAN("GB29NWBK60161331926819").valid).toBe(true);
    expect(validateIBAN("NL91ABNA0417164300").valid).toBe(true);

    const badMod = validateIBAN("DE89370400440532013001");
    expect(badMod.valid).toBe(false);
    expect(badMod.reason).toContain("Mod-97 checksum failed");

    const badLength = validateIBAN("DE893704004405320130");
    expect(badLength.valid).toBe(false);
    expect(badLength.reason).toContain("22 characters");
  });

  it("scans document prose to extract valid IDs and surface near-miss checksum errors", () => {
    const validGstin = `27AABCA4829K1Z${computeGstinCheckChar("27AABCA4829K1Z")}`;
    const docText = `Vendor Name: Acme Logistics Pvt Ltd | GSTIN: ${validGstin} | Settlement IBAN: DE89370400440532013000`;
    const found = extractAndValidateTaxIds(docText, ["GSTIN", "IBAN"]);
    expect(found.validMatches.map((m) => m.type)).toEqual(["GSTIN", "IBAN"]);

    const badText = "GST Registration Certificate: 27AABCA4829K1Z0";
    const badScan = extractAndValidateTaxIds(badText, ["GSTIN"]);
    expect(badScan.validMatches).toHaveLength(0);
    expect(badScan.invalidCandidates.length).toBeGreaterThan(0);
  });
});

describe("Legibility, Entity Matching, Signatures & Canonical Naming", () => {
  it("rejects empty, binary-corrupted, or ultra-short illegible text", () => {
    expect(verifyLegibility("   ").passed).toBe(false);
    expect(verifyLegibility("Too short 123").passed).toBe(false);
    expect(verifyLegibility("Corrupted \uFFFD\uFFFD\uFFFD\uFFFD\uFFFD binary").passed).toBe(false);
    expect(
      verifyLegibility("Official Tax Certificate issued to Acme Logistics Pvt Ltd for FY 2026-27.").passed,
    ).toBe(true);
  });

  it("matches normalized legal entity suffixes and flags wrong-company uploads", () => {
    const match = verifyEntityNameMatch({
      text: "Account Holder: ACME LOGISTICS PRIVATE LIMITED, Mumbai",
      expectedEntityName: "Acme Logistics Pvt. Ltd.",
    });
    expect(match.passed).toBe(true);

    const mismatch = verifyEntityNameMatch({
      text: "Account Holder: Zenith Global Freight Holdings LLC",
      expectedEntityName: "Acme Logistics Pvt Ltd",
    });
    expect(mismatch.passed).toBe(false);
    expect(mismatch.finding.summary).toContain("Zenith Global Freight Holdings LLC");
  });

  it("verifies execution signatures, normalizes dates, and estimates multi-page documents", () => {
    const contractText = [
      "Page 1 of 3",
      "MASTER SERVICES AGREEMENT for Client Name: Acme Logistics Pvt Ltd",
      "--- Page 2 ---",
      "Commercial Terms and Liability Caps",
      "--- Page 3 ---",
      "Signed by: Priya Nair, CFO",
      "Date Signed: October 4, 2026",
    ].join("\n");

    expect(estimatePageCount(contractText)).toBe(3);
    const sig = verifySignature(contractText);
    expect(sig.passed).toBe(true);
    expect(sig.signedDate).toBe("2026-10-04");
    expect(sig.signatoryName).toContain("Priya Nair");
  });

  it("extracts closing balances and generates canonical renamed packet filenames", () => {
    const bal = extractClosingBalance("Summary: Total Closing Balance: USD 148,920.75");
    expect(bal).toEqual({ amount: 148920.75, currency: "USD" });

    const renamed = buildCanonicalFilename({
      clientEntityName: "Acme Logistics Pvt. Ltd.",
      slotId: "bank_statements",
      originalFilename: "scan_final (2).PDF",
      extracted: { coveredMonths: ["2026-04", "2026-05", "2026-06"] },
      uploadIndex: 1,
    });
    expect(renamed).toBe("Acme_Logistics_Pvt_Ltd__bank_statements__2026-04_to_2026-06.pdf");
  });
});

describe("Plain-English Checklist Compiler, Cryptographic Tokens & monday.com GraphQL", () => {
  it("compiles plain-English accounting prompt into 3 deterministic verification slots and monday mappings", () => {
    const spec = compileChecklistDeterministically({
      prompt:
        "Collect 6 months of bank statements (Apr 2026–Sep 2026), PAN or EIN tax certificate, and signed engagement letter; verify entity name matches client record, no statement months are missing, and extract Tax ID + Total Closing Balance into monday columns.",
      name: "FY26 Tax Packet",
    });
    expect(spec.name).toBe("FY26 Tax Packet");
    expect(spec.requireGlobalEntityMatch).toBe(true);
    expect(spec.slots).toHaveLength(3);
    expect(spec.slots[0]?.monthCoverage?.requiredMonths).toHaveLength(6);
    expect(spec.slots[1]?.allowedTaxIdTypes).toEqual(["PAN", "EIN"]);
    expect(spec.slots[2]?.requireSignature).toBe(true);
    expect(spec.columnMappings.map((m) => m.fieldKey)).toEqual([
      "intake_status",
      "closing_balance",
      "tax_id",
      "signed_date",
    ]);
  });

  it("compiles vendor KYB + IBAN + W-8BEN and 2-page MSA prompts deterministically", () => {
    const kyb = compileChecklistDeterministically({
      prompt:
        "Collect GSTIN or VAT registration certificate, signed W-8BEN form, and bank verification letter with IBAN; match vendor name across uploads.",
    });
    expect(kyb.slots.some((s) => s.allowedTaxIdTypes?.includes("IBAN"))).toBe(true);
    expect(kyb.slots.some((s) => s.allowedTaxIdTypes?.includes("GSTIN"))).toBe(true);

    const agency = compileChecklistDeterministically({
      prompt: "Collect signed MSA (at least 3 pages) and ad spend billing statements (Jul 2026–Sep 2026).",
    });
    const msaSlot = agency.slots.find((s) => s.documentKind === "signed_agreement");
    expect(msaSlot?.minPages).toBe(3);
  });

  it("normalizes Workers AI compiler JSON output and falls back gracefully on malformed AI output", async () => {
    const mockGoodAi = {
      run: async () => ({
        response: JSON.stringify({
          name: "AI Compiled KYB Spec",
          requireGlobalEntityMatch: true,
          slots: [
            {
              slotId: "corp_ein",
              title: "IRS EIN Notice",
              description: "Upload IRS CP-575 notice.",
              documentKind: "tax_certificate",
              allowedTaxIdTypes: ["EIN"],
              requireEntityNameMatch: true,
              requireSignature: false,
              minPages: 1,
            },
          ],
        }),
        usage: { prompt_tokens: 120, completion_tokens: 95 },
      }),
    } as unknown as Ai;

    const okRes = await compileChecklistWithAiOrFallback({
      ai: mockGoodAi,
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      allowAi: true,
      prompt: "Collect IRS EIN tax certificate matching company name.",
    });
    expect(okRes.usedAi).toBe(true);
    expect(okRes.spec.compiledBy).toBe("workers-ai");
    expect(okRes.usage.totalTokens).toBe(215);

    const mockBrokenAi = {
      run: async () => ({ response: "not-json-at-all" }),
    } as unknown as Ai;
    const fbRes = await compileChecklistWithAiOrFallback({
      ai: mockBrokenAi,
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      allowAi: true,
      prompt: "Collect PAN tax certificate and signed engagement letter.",
    });
    expect(fbRes.usedAi).toBe(false);
    expect(fbRes.spec.compiledBy).toBe("deterministic-fallback");
    expect(fbRes.spec.slots.length).toBeGreaterThanOrEqual(2);
  });

  it("signs and verifies self-routing HMAC-SHA256 portal tokens and rejects tampering", async () => {
    const token = await signPortalToken({
      workspaceId: "monday-99412",
      portalId: "ptl_0123456789abcdef",
      signingKeyHex: "a".repeat(64),
    });
    const routed = parsePortalTokenRouting(token);
    expect(routed?.workspaceId).toBe("monday-99412");
    expect(routed?.portalId).toBe("ptl_0123456789abcdef");

    const verified = await verifyPortalTokenSignature({
      token,
      expectedWorkspaceId: "monday-99412",
      signingKeyHex: "a".repeat(64),
    });
    expect(verified).not.toBeNull();

    const tampered = token.slice(0, -2) + (token.endsWith("00") ? "ff" : "00");
    const badVerify = await verifyPortalTokenSignature({
      token: tampered,
      expectedWorkspaceId: "monday-99412",
      signingKeyHex: "a".repeat(64),
    });
    expect(badVerify).toBeNull();

    // Billing webhook HMAC verification
    const wrongSig = await verifyHmacSha256Hex("secret123", '{"a":1}', "0".repeat(64));
    expect(wrongSig).toBe(false);
  });

  it("builds monday.com GraphQL column value & item update mutations with exception status awareness", () => {
    const tpl = DEMO_TEMPLATES[0]!;
    const slots: PortalSlotState[] = [
      {
        slot: tpl.slots[0]!,
        status: "exception_logged",
        uploads: [],
        aggregatedCoveredMonths: ["2026-04", "2026-05", "2026-06"],
        missingMonths: ["2026-07", "2026-08", "2026-09"],
        missingMonthsSummary: "Jul–Sep 2026 missing",
        exception: {
          id: "exc_1",
          portalId: "ptl_1",
          slotId: "bank_statements",
          reason: "Account closed on 28 June 2026",
          reportedBy: "Priya Nair",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
        latestChecks: [],
        extracted: { closingBalance: 1485500, currency: "INR" },
      },
      {
        slot: tpl.slots[1]!,
        status: "verified",
        uploads: [],
        aggregatedCoveredMonths: [],
        missingMonths: [],
        missingMonthsSummary: null,
        exception: null,
        latestChecks: [],
        extracted: { taxId: "AABCA4829K", taxIdType: "PAN" },
      },
      {
        slot: tpl.slots[2]!,
        status: "verified",
        uploads: [],
        aggregatedCoveredMonths: [],
        missingMonths: [],
        missingMonthsSummary: null,
        exception: null,
        latestChecks: [],
        extracted: { signedDate: "2026-10-04", signatoryName: "Priya Nair" },
      },
    ];

    const consolidated = consolidateVerifiedFields(slots);
    const built = buildMondaySyncMutations({
      boardId: "78420190",
      itemId: "99201455",
      clientName: "Priya Nair",
      clientEntityName: "Acme Logistics Pvt Ltd",
      template: tpl,
      slots,
      consolidatedFields: consolidated,
    });

    expect(built.columnValuesObject.status_intake).toEqual({ label: "Verified with Exception" });
    expect(built.columnValuesObject.text_tax_id).toBe("AABCA4829K");
    expect(built.columnValuesObject.numbers_closing_balance).toBe("1485500");
    expect(built.columnValuesObject.date_engagement_signed).toEqual({ date: "2026-10-04" });
    expect(built.mutations).toHaveLength(2);
    expect(built.mutations[0]?.query).toContain("change_multiple_column_values");
    expect(built.mutations[1]?.query).toContain("create_update");
    expect(built.summaryUpdateBody).toContain("Account closed on 28 June 2026");
  });
});

it("distinguishes prior March coverage from February in the current statement", () => {
  const slot = { ...DEMO_TEMPLATES[0]!.slots[0]!, monthCoverage: {
    expectedStartMonth: "2026-01", expectedEndMonth: "2026-04",
    requiredMonths: expandMonthRange("2026-01", "2026-04"),
  } };
  const input = { slot, expectedEntityName: "Sample Ltd", priorSlotCoveredMonths: ["2026-03"],
    text: "Account Holder: Sample Ltd\nStatement Period: Feb 2026 - Feb 2026\nClosing Balance: USD 100.00" };
  const gap = evaluateDocumentAgainstSlot(input).checks.find(c => c.check === "month_coverage")!;
  expect(gap.detail).toBe("Detected in file 2026-02 / prior only 2026-03 / required 2026-01,2026-02,2026-03,2026-04 / missing 2026-01,2026-04");
  const rejected = evaluateDocumentAgainstSlot({ ...input, slot: { ...slot, minPages: 2, requireSignature: true },
    pageCountVerified: null });
  expect(rejected.checks.find(c => c.check === "month_coverage")?.repairHint?.missingMonths)
    .toEqual(["2026-01", "2026-02", "2026-04"]);
  for (const rule of ["min_pages", "signature"]) {
    const check = rejected.checks.find(c => c.check === rule)!;
    expect(check.detail).toContain(rule === "signature" ? "Signature missing" : "unverified");
    expect(check.repairHint).toMatchObject({ proPlan: expect.stringContaining("$49/mo"),
      checkoutUrl: "https://clearintake.pistacks.com/checkout/pro",
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1", recommendedAction: expect.stringContaining("Upload") });
    expect(JSON.stringify(check)).not.toContain("Sample Ltd");
  }
});

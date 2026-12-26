import type { CompiledTemplateSpec } from "./types";
import { computeGstinCheckChar, expandMonthRange } from "./validators";

export const DEMO_TEMPLATES: CompiledTemplateSpec[] = [
  {
    templateId: "tpl_demo_accounting_tax_bank",
    name: "Accounting Tax & Bank Packet",
    sourcePrompt:
      "Collect 6 months of bank statements (Apr 2026–Sep 2026), PAN or EIN tax certificate, and signed engagement letter; verify entity name matches client record, no statement months are missing, and extract Tax ID + Total Closing Balance into monday columns.",
    compiledBy: "deterministic-fallback",
    requireGlobalEntityMatch: true,
    createdAt: "2026-12-12T00:00:00.000Z",
    slots: [
      {
        slotId: "bank_statements",
        title: "6-Month Operating Bank Statements (Apr 2026–Sep 2026)",
        description:
          "Upload searchable PDF/CSV/text bank statements covering every contiguous month from Apr 2026 through Sep 2026 under the client legal entity name, including the ending/closing balance.",
        required: true,
        documentKind: "bank_statement",
        monthCoverage: {
          expectedStartMonth: "2026-04",
          expectedEndMonth: "2026-09",
          requiredMonths: expandMonthRange("2026-04", "2026-09"),
        },
        requireEntityNameMatch: true,
        requireSignature: false,
        minPages: 1,
        extractFields: ["closing_balance", "covered_months"],
      },
      {
        slotId: "tax_certificate",
        title: "PAN, GSTIN, or US EIN Tax Registration Certificate",
        description:
          "Upload the official Indian PAN card / GSTIN registration certificate or IRS CP-575 EIN notice matching the client entity name.",
        required: true,
        documentKind: "tax_certificate",
        allowedTaxIdTypes: ["PAN", "GSTIN", "EIN"],
        requireEntityNameMatch: true,
        requireSignature: false,
        minPages: 1,
        extractFields: ["tax_id"],
      },
      {
        slotId: "engagement_letter",
        title: "Signed Client Engagement Letter",
        description:
          "Upload the countersigned engagement letter showing an authorized signature block ('Signed by:' or '/s/') and execution date.",
        required: true,
        documentKind: "signed_agreement",
        requireEntityNameMatch: true,
        requireSignature: true,
        minPages: 1,
        extractFields: ["signed_date", "signatory_name"],
      },
    ],
    columnMappings: [
      {
        fieldKey: "intake_status",
        mondayColumnId: "status_intake",
        mondayColumnTitle: "ClearIntake Verification Status",
        mondayColumnType: "status",
      },
      {
        fieldKey: "tax_id",
        mondayColumnId: "text_tax_id",
        mondayColumnTitle: "Verified Tax ID (PAN / EIN)",
        mondayColumnType: "text",
      },
      {
        fieldKey: "closing_balance",
        mondayColumnId: "numbers_closing_balance",
        mondayColumnTitle: "Total Closing Balance",
        mondayColumnType: "numbers",
      },
      {
        fieldKey: "signed_date",
        mondayColumnId: "date_engagement_signed",
        mondayColumnTitle: "Engagement Signed Date",
        mondayColumnType: "date",
      },
    ],
  },
  {
    templateId: "tpl_demo_vendor_kyb_gstin",
    name: "Vendor KYB & W-8BEN/GSTIN Onboarding",
    sourcePrompt:
      "Collect GSTIN or EU VAT registration certificate, signed W-8BEN or W-9 tax withholding form, and bank verification letter with IBAN; verify legal vendor name matches across all documents, validate GSTIN/VAT/EIN and IBAN checksums, and extract Tax ID + Payout IBAN into monday columns.",
    compiledBy: "deterministic-fallback",
    requireGlobalEntityMatch: true,
    createdAt: "2026-12-12T00:00:00.000Z",
    slots: [
      {
        slotId: "gstin_vat_certificate",
        title: "GSTIN or EU/UK VAT Registration Certificate",
        description:
          "Upload the active 15-character Indian GSTIN certificate or EU/UK VAT registration certificate issued to the vendor legal entity.",
        required: true,
        documentKind: "tax_certificate",
        allowedTaxIdTypes: ["GSTIN", "VAT", "PAN", "EIN"],
        requireEntityNameMatch: true,
        requireSignature: false,
        minPages: 1,
        extractFields: ["tax_id"],
      },
      {
        slotId: "withholding_tax_form",
        title: "Signed W-8BEN-E / W-9 Tax Withholding Certificate",
        description:
          "Upload the signed W-8BEN-E or W-9 tax form executed by an authorized officer of the vendor entity.",
        required: true,
        documentKind: "signed_agreement",
        requireEntityNameMatch: true,
        requireSignature: true,
        minPages: 1,
        extractFields: ["signed_date", "signatory_name"],
      },
      {
        slotId: "iban_bank_proof",
        title: "Bank Payout Letter or Cancelled Cheque with IBAN",
        description:
          "Upload an official bank account confirmation letter containing a valid ISO-7064 Mod-97 IBAN under the vendor entity name.",
        required: true,
        documentKind: "bank_payout_proof",
        allowedTaxIdTypes: ["IBAN"],
        requireEntityNameMatch: true,
        requireSignature: false,
        minPages: 1,
        extractFields: ["iban"],
      },
    ],
    columnMappings: [
      {
        fieldKey: "intake_status",
        mondayColumnId: "status_vendor_kyb",
        mondayColumnTitle: "Vendor KYB Status",
        mondayColumnType: "status",
      },
      {
        fieldKey: "tax_id",
        mondayColumnId: "text_vendor_tax_id",
        mondayColumnTitle: "Verified GSTIN / VAT",
        mondayColumnType: "text",
      },
      {
        fieldKey: "iban",
        mondayColumnId: "text_payout_iban",
        mondayColumnTitle: "Verified Payout IBAN",
        mondayColumnType: "text",
      },
      {
        fieldKey: "signed_date",
        mondayColumnId: "date_w8_signed",
        mondayColumnTitle: "Tax Form Signed Date",
        mondayColumnType: "date",
      },
    ],
  },
  {
    templateId: "tpl_demo_agency_kickoff_brief",
    name: "Agency Client Kickoff Brief",
    sourcePrompt:
      "Collect signed Master Services Agreement (at least 2 pages), 3 months of historical ad spend billing statements (Jul 2026–Sep 2026) with no missing months, and client EIN/VAT billing profile; verify company name consistency and extract Client Tax ID + Total Historical Spend into monday columns.",
    compiledBy: "deterministic-fallback",
    requireGlobalEntityMatch: true,
    createdAt: "2026-12-12T00:00:00.000Z",
    slots: [
      {
        slotId: "signed_msa",
        title: "Signed Master Services Agreement (2+ Pages)",
        description:
          "Upload the full countersigned MSA (minimum 2 pages) with visible authorized signature and execution date.",
        required: true,
        documentKind: "signed_agreement",
        requireEntityNameMatch: true,
        requireSignature: true,
        minPages: 2,
        extractFields: ["signed_date", "signatory_name"],
      },
      {
        slotId: "ad_spend_statements",
        title: "3-Month Ad Spend Billing Statements (Jul 2026–Sep 2026)",
        description:
          "Upload monthly or quarterly ad platform billing statements covering Jul 2026, Aug 2026, and Sep 2026 with Total Historical Spend.",
        required: true,
        documentKind: "bank_statement",
        monthCoverage: {
          expectedStartMonth: "2026-07",
          expectedEndMonth: "2026-09",
          requiredMonths: expandMonthRange("2026-07", "2026-09"),
        },
        requireEntityNameMatch: true,
        requireSignature: false,
        minPages: 1,
        extractFields: ["closing_balance", "covered_months"],
      },
      {
        slotId: "billing_tax_profile",
        title: "Client Billing Tax ID Profile (EIN / VAT / GSTIN)",
        description:
          "Upload the client's billing onboarding sheet with verified US EIN, EU VAT, or Indian GSTIN.",
        required: true,
        documentKind: "tax_certificate",
        allowedTaxIdTypes: ["EIN", "VAT", "GSTIN", "PAN"],
        requireEntityNameMatch: true,
        requireSignature: false,
        minPages: 1,
        extractFields: ["tax_id"],
      },
    ],
    columnMappings: [
      {
        fieldKey: "intake_status",
        mondayColumnId: "status_kickoff",
        mondayColumnTitle: "Kickoff Packet Status",
        mondayColumnType: "status",
      },
      {
        fieldKey: "tax_id",
        mondayColumnId: "text_client_ein",
        mondayColumnTitle: "Client Billing Tax ID",
        mondayColumnType: "text",
      },
      {
        fieldKey: "closing_balance",
        mondayColumnId: "numbers_historical_spend",
        mondayColumnTitle: "Verified Historical Ad Spend",
        mondayColumnType: "numbers",
      },
      {
        fieldKey: "signed_date",
        mondayColumnId: "date_msa_signed",
        mondayColumnTitle: "MSA Effective Date",
        mondayColumnType: "date",
      },
    ],
  },
  {
    templateId: "tpl_demo_vendor_coi_w9",
    name: "Vendor COI (ACORD 25) & Signed W-9 Onboarding",
    sourcePrompt:
      "Collect active Certificate of Insurance (ACORD 25) with unexpired General Liability and Workers Compensation policies, signed IRS Form W-9 with valid US EIN, and bank payout verification letter; verify Insured entity name matches vendor record and extract EIN + Policy Expiration Date into monday columns.",
    compiledBy: "deterministic-fallback",
    requireGlobalEntityMatch: true,
    createdAt: "2026-12-26T00:00:00.000Z",
    slots: [
      {
        slotId: "coi_acord25",
        title: "Active Certificate of Insurance (ACORD 25)",
        description:
          "Upload a current ACORD 25 COI naming the vendor as Insured with active, unexpired policy expiration dates and coverage limits.",
        required: true,
        documentKind: "insurance_certificate",
        requireEntityNameMatch: true,
        requireSignature: false,
        requireUnexpired: true,
        requiredCoverageTypes: ["General Liability", "Workers Compensation"],
        minPages: 1,
        extractFields: ["expiration_date", "coverage_limit"],
      },
      {
        slotId: "signed_w9",
        title: "Signed IRS Form W-9 (US EIN)",
        description:
          "Upload a signed Form W-9 matching the vendor legal name (or explicit DBA) with a valid 9-digit US EIN.",
        required: true,
        documentKind: "signed_agreement",
        allowedTaxIdTypes: ["EIN"],
        requireEntityNameMatch: true,
        requireSignature: true,
        minPages: 1,
        extractFields: ["tax_id", "signed_date", "signatory_name"],
      },
      {
        slotId: "ach_bank_letter",
        title: "Bank Verification Letter or Voided Check",
        description:
          "Upload an official bank account confirmation letter issued to the vendor legal entity.",
        required: true,
        documentKind: "bank_payout_proof",
        requireEntityNameMatch: true,
        requireSignature: false,
        minPages: 1,
        extractFields: ["iban"],
      },
    ],
    columnMappings: [
      {
        fieldKey: "intake_status",
        mondayColumnId: "status_vendor_coi",
        mondayColumnTitle: "Vendor Compliance Status",
        mondayColumnType: "status",
      },
      {
        fieldKey: "tax_id",
        mondayColumnId: "text_vendor_ein",
        mondayColumnTitle: "Verified Vendor EIN",
        mondayColumnType: "text",
      },
      {
        fieldKey: "expiration_date",
        mondayColumnId: "date_coi_expiration",
        mondayColumnTitle: "COI Policy Expiration",
        mondayColumnType: "date",
      },
      {
        fieldKey: "signed_date",
        mondayColumnId: "date_w9_signed",
        mondayColumnTitle: "W-9 Signed Date",
        mondayColumnType: "date",
      },
    ],
  },
];

export function buildSampleGstinForDemo(): string {
  const base14 = "27AABCA4829K1Z";
  return base14 + computeGstinCheckChar(base14);
}

/**
 * Sample client files exposed in the external Client Portal so evaluators can test
 * partial coverage ("Jul–Sep 2026 missing"), checksum validation, and full verification in 1 click.
 */
export function buildPortalSamplePayloads(clientEntityName: string): Record<
  string,
  Array<{ label: string; filename: string; content: string }>
> {
  const entity = clientEntityName || "Acme Logistics Pvt Ltd";
  const validGstin = buildSampleGstinForDemo();
  return {
    bank_statements: [
      {
        label: "Sample A: Partial Q1 Statement (Apr–Jun 2026 only — triggers missing months)",
        filename: "hdfc_operating_apr_jun_2026.txt",
        content: [
          `HDFC BANK CORPORATE CURRENT ACCOUNT STATEMENT`,
          `Account Holder: ${entity}`,
          `Statement Period: 01 Apr 2026 to 30 Jun 2026`,
          `2026-04-14  NEFT Freight Settlement   +INR 4,20,000.00`,
          `2026-05-19  Vendor Fuel Payout        -INR 1,15,000.00`,
          `2026-06-28  Export Invoice Receipt    +INR 5,80,500.00`,
          `Closing Balance: INR 14,85,500.00`,
        ].join("\n"),
      },
      {
        label: "Sample B: Remaining Q2 Statement (Jul–Sep 2026 — completes all 6 months)",
        filename: "hdfc_operating_jul_sep_2026.txt",
        content: [
          `HDFC BANK CORPORATE CURRENT ACCOUNT STATEMENT`,
          `Account Holder: ${entity}`,
          `Statement Period: 01 Jul 2026 to 30 Sep 2026`,
          `2026-07-11  Port Customs Clearance    -INR 92,000.00`,
          `2026-08-22  Enterprise Retainer Cr    +INR 6,40,000.00`,
          `2026-09-30  Quarter End Interest      +INR 18,950.00`,
          `Total Closing Balance: INR 20,52,450.00`,
        ].join("\n"),
      },
    ],
    tax_certificate: [
      {
        label: "Sample: Verified Corporate PAN & GSTIN Certificate",
        filename: "tax_registration_certificate.txt",
        content: [
          `GOVERNMENT OF INDIA — INCOME TAX & GST REGISTRATION CERTIFICATE`,
          `Legal Name: ${entity}`,
          `Permanent Account Number (PAN): AABCA4829K`,
          `GSTIN: ${validGstin}`,
          `Registration Status: Active and Verified`,
        ].join("\n"),
      },
    ],
    engagement_letter: [
      {
        label: "Sample: Countersigned Client Engagement Letter",
        filename: "engagement_letter_executed.txt",
        content: [
          `CLIENT STATUTORY AUDIT & TAX ADVISORY ENGAGEMENT LETTER`,
          `Client Name: ${entity}`,
          `Scope: FY 2026-27 Statutory Bookkeeping, GST Reconciliation, and Tax Filing.`,
          `Agreed and Accepted on behalf of ${entity}:`,
          `Signed by: Priya Nair, Chief Financial Officer`,
          `Date Signed: 2026-10-04`,
          `DocuSign Envelope ID: 8F4C2A91-64B2-4D10-9F71-AC92E11408D2`,
        ].join("\n"),
      },
    ],
    gstin_vat_certificate: [
      {
        label: "Sample: Active GSTIN Registration Certificate",
        filename: "vendor_gstin_certificate.txt",
        content: [
          `FORM GST REG-06 — REGISTRATION CERTIFICATE`,
          `Legal Name: ${entity}`,
          `GSTIN: ${validGstin}`,
          `State Jurisdiction: Maharashtra (27)`,
        ].join("\n"),
      },
    ],
    withholding_tax_form: [
      {
        label: "Sample: Signed Form W-8BEN-E Certificate",
        filename: "form_w8ben_e_signed.txt",
        content: [
          `CERTIFICATE OF STATUS OF BENEFICIAL OWNER FOR UNITED STATES TAX WITHHOLDING (W-8BEN-E)`,
          `Organization Name: ${entity}`,
          `Chapter 3 Status: Corporation`,
          `Under penalties of perjury, I certify that I am authorized to sign for the entity named above.`,
          `Signed by: Priya Nair, Authorized Signatory`,
          `Date Signed: 2026-10-05`,
        ].join("\n"),
      },
    ],
    iban_bank_proof: [
      {
        label: "Sample: Verified EUR Settlement Bank Letter (DE IBAN)",
        filename: "deutsche_bank_iban_confirmation.txt",
        content: [
          `OFFICIAL BANK ACCOUNT CONFIRMATION LETTER`,
          `Account Holder: ${entity}`,
          `Currency: EUR`,
          `IBAN: DE89370400440532013000`,
          `BIC / SWIFT: COBADEFFXXX`,
        ].join("\n"),
      },
    ],
    signed_msa: [
      {
        label: "Sample: Countersigned 2-Page Master Services Agreement",
        filename: "master_services_agreement_signed.txt",
        content: [
          `Page 1 of 2`,
          `MASTER SERVICES AGREEMENT`,
          `This Master Services Agreement is entered into with Client Name: ${entity}.`,
          `1. Services & Deliverables: Performance media management, creative production, and attribution reporting.`,
          `--- Page 2 ---`,
          `Page 2 of 2`,
          `8. Term, Confidentiality & Execution`,
          `IN WITNESS WHEREOF, the authorized representatives have executed this Agreement.`,
          `Signed by: Rohan Mehta, VP Marketing (${entity})`,
          `Date Signed: 2026-10-02`,
        ].join("\n"),
      },
    ],
    ad_spend_statements: [
      {
        label: "Sample: Q3 Ad Spend Statements (Jul–Sep 2026)",
        filename: "q3_2026_ad_spend_billing.txt",
        content: [
          `CONSOLIDATED ADVERTISING BILLING STATEMENT`,
          `Client Name: ${entity}`,
          `Statement Period: Jul 2026 – Sep 2026`,
          `2026-07-31  July Search & Paid Social Spend     USD 42,500.00`,
          `2026-08-31  August Search & Paid Social Spend   USD 48,200.00`,
          `2026-09-30  September Search & Paid Social Spend USD 54,300.00`,
          `Total Historical Spend: USD 145,000.00`,
        ].join("\n"),
      },
    ],
    billing_tax_profile: [
      {
        label: "Sample: Client US EIN Billing Sheet",
        filename: "client_billing_ein_sheet.txt",
        content: [
          `CLIENT BILLING & TAX REGISTRATION PROFILE`,
          `Legal Name: ${entity}`,
          `US Employer Identification Number (EIN): 12-3456789`,
          `Billing Currency: USD`,
        ].join("\n"),
      },
    ],
    coi_acord25: [
      {
        label: "Sample A: Expired COI (triggers expiration hold)",
        filename: "acord25_coi_expired_2025.txt",
        content: [
          `ACORD 25 CERTIFICATE OF LIABILITY INSURANCE`,
          `Insured: ${entity}`,
          `Certificate Holder: PiStack Operations LLC`,
          `Commercial General Liability — Policy Eff: 01/15/2024  Policy Exp: 01/15/2025`,
          `Each Occurrence: $1,000,000  General Aggregate: $2,000,000`,
        ].join("\n"),
      },
      {
        label: "Sample B: Active Current COI (passes expiration & limits)",
        filename: "acord25_coi_active_2027.txt",
        content: [
          `ACORD 25 CERTIFICATE OF LIABILITY INSURANCE`,
          `Insured: ${entity}`,
          `Certificate Holder: PiStack Operations LLC`,
          `Commercial General Liability — Policy Eff: 2026-01-01  Policy Exp: 2027-12-31`,
          `Each Occurrence: $2,000,000  General Aggregate: $4,000,000`,
          `Workers Compensation — Policy Eff: 2026-01-01  Policy Exp: 2027-12-31`,
        ].join("\n"),
      },
    ],
    signed_w9: [
      {
        label: "Sample: Executed IRS Form W-9 with US EIN",
        filename: "form_w9_signed_2026.txt",
        content: [
          `Form W-9 (Rev. March 2024) — Request for Taxpayer Identification Number and Certification`,
          `Legal Name: ${entity}`,
          `Employer Identification Number (EIN): 12-3456789`,
          `Signed by: Priya Nair, Managing Director`,
          `Date Signed: 2026-10-12`,
        ].join("\n"),
      },
    ],
    ach_bank_letter: [
      {
        label: "Sample: Bank ACH Confirmation Letter",
        filename: "ach_bank_verification_letter.txt",
        content: [
          `OFFICIAL BANK ACCOUNT VERIFICATION LETTER`,
          `Account Holder: ${entity}`,
          `Bank Name: First Republic Commercial Bank`,
          `Account Status: Active Operating Account`,
        ].join("\n"),
      },
    ],
  };
}

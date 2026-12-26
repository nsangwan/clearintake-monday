import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  buildClientFollowUpEmail,
  buildComplianceAuditHtml,
  buildMondayImportCsv,
  buildReadinessTrackerXlsx,
  sanitizeCsvCell,
} from "../src/deliverables";
import { redactPiiForLlm } from "../src/pii";
import { extractPdfText } from "../src/statementText";
import type { PortalSnapshot } from "../src/types";
import {
  extractInsurancePolicies,
  verifyEntityNameMatch,
  verifyPolicyExpiration,
} from "../src/validators";
import { parseXlsxWorkbook } from "../src/xlsxParser";

async function deflateBytes(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(input as BufferSource).then(() => writer.close());
  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  await writePromise;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

describe("Pillar 1: Messy Real-World Data (FlateDecode PDF, XLSX, COI Expiration, DBA, PII)", () => {
  it("extracts text and verified page count from FlateDecode compressed PDFs and detects scanned/encrypted PDFs", async () => {
    const streamBody = new TextEncoder().encode(
      "BT (Legal Name: Apex Builders LLC) Tj (EIN: 12-3456789) Tj ET",
    );
    const compressed = await deflateBytes(streamBody);
    const header = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Filter /FlateDecode /Length " +
        compressed.byteLength +
        " >>\nstream\n",
    );
    const footer = new TextEncoder().encode("\nendstream\nendobj\n%%EOF");
    const pdf = new Uint8Array(header.length + compressed.length + footer.length);
    pdf.set(header, 0);
    pdf.set(compressed, header.length);
    pdf.set(footer, header.length + compressed.length);

    const extracted = await extractPdfText(pdf.buffer);
    expect(extracted.status).toBe("complete");
    expect(extracted.pageCount).toBe(2);
    expect(extracted.text).toContain("Apex Builders LLC");
    expect(extracted.text).toContain("12-3456789");

    // Encrypted PDF -> unsupported + null pageCount
    const encPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Encrypt 2 0 R /Type /Page >> endobj\n%%EOF");
    const encRes = await extractPdfText(encPdf.buffer);
    expect(encRes.status).toBe("unsupported");
    expect(encRes.pageCount).toBeNull();

    // Image-only scanned PDF -> scanned + null pageCount
    const scannedPdf = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj << /Type /Page /Subtype /Image >> stream\n\x00\x01\x02\nendstream\nendobj\n%%EOF",
    );
    const scanRes = await extractPdfText(scannedPdf.buffer);
    expect(scanRes.status).toBe("scanned");
    expect(scanRes.pageCount).toBeNull();
  });

  it("validates multi-policy ACORD 25 COIs independently so a valid GL policy never masks an expired Workers Comp policy", () => {
    const coiText = [
      "ACORD 25 CERTIFICATE OF LIABILITY INSURANCE",
      "Insured: Northstar Builders LLC",
      "Certificate Holder: PiStack Operations LLC",
      "Commercial General Liability — Policy Eff: 2026-01-01  Policy Exp: 2027-12-31",
      "Each Occurrence: $1,000,000  General Aggregate: $2,000,000",
      "Workers Compensation — Policy Eff: 2025-01-01  Policy Exp: 2026-01-15",
    ].join("\n");

    const policies = extractInsurancePolicies(coiText);
    expect(policies).toHaveLength(2);

    const check = verifyPolicyExpiration({
      policies,
      requiredCoverageTypes: ["General Liability", "Workers Compensation"],
      referenceDateIso: "2026-12-26",
    });
    expect(check.passed).toBe(false);
    expect(check.finding.summary).toContain("Workers Compensation");
    expect(check.finding.summary).toContain("2026-01-15");
  });

  it("handles explicit DBA matching, rejects COI Certificate Holder spoofing, and flags ambiguous abbreviations", () => {
    const dbaDoc = [
      "Form W-9",
      "Legal Name: Northstar Construction Holdings LLC",
      "Business name/disregarded entity name: Northstar Builders",
    ].join("\n");
    const dbaRes = verifyEntityNameMatch({
      text: dbaDoc,
      expectedEntityName: "Northstar Builders",
    });
    expect(dbaRes.passed).toBe(true);
    expect(dbaRes.matchGrade).toBe("explicit_dba");

    // COI where Insured is a DIFFERENT company and expected entity is only Certificate Holder
    const spoofCoi = [
      "ACORD 25 CERTIFICATE OF LIABILITY INSURANCE",
      "Insured: Unrelated Contracting Corp",
      "Certificate Holder: Acme Services LLC",
    ].join("\n");
    const spoofRes = verifyEntityNameMatch({
      text: spoofCoi,
      expectedEntityName: "Acme Services LLC",
    });
    expect(spoofRes.passed).toBe(false);
    expect(spoofRes.matchGrade).toBe("mismatch");

    // Abbreviated entity name -> abbreviated_candidate (routes to reviewer confirmation)
    const abbrRes = verifyEntityNameMatch({
      text: "Account Holder: Northstar Constr LLC",
      expectedEntityName: "Northstar Construction LLC",
    });
    expect(abbrRes.passed).toBe(false);
    expect(abbrRes.matchGrade).toBe("abbreviated_candidate");
  });

  it("redacts SSNs, bank account/routing numbers, passport/DL numbers, and masks Tax IDs/IBANs for LLMs", () => {
    const dirty = [
      "SSN: 123-45-6789",
      "Account Number: 000987654321",
      "Routing Number: 021000021",
      "Passport No: X99887766",
      "EIN: 12-3456789",
      "IBAN: DE89370400440532013000",
    ].join("\n");

    const clean = redactPiiForLlm(dirty);
    expect(clean).not.toContain("123-45-6789");
    expect(clean).not.toContain("000987654321");
    expect(clean).not.toContain("021000021");
    expect(clean).not.toContain("X99887766");
    expect(clean).not.toContain("12-3456789");
    expect(clean).not.toContain("DE89370400440532013000");
    expect(clean).toContain("[REDACTED-SSN]");
    expect(clean).toContain("[REDACTED-ROUTING]");
    expect(clean).toContain("[REDACTED-ID]");
  });
});

describe("Pillar 2 & Security Gates G0–G5: Workspace Auth, Client/Reviewer Separation, CAS, Advisor Auth", () => {
  it("protects non-demo workspace ownership, redacts unauthenticated overview tokens, and blocks monday-* standalone claims", async () => {
    // 1. monday-* namespace rejected on standalone claim
    const mondayClaim = await exports.default.fetch("https://clearintake.example/api/v1/session/standalone", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: "monday-123456" }),
    });
    expect(mondayClaim.status).toBe(403);

    // 2. Claim brand-new standalone workspace
    const wsId = "ws-auth-guard-test";
    const claimRes = await exports.default.fetch("https://clearintake.example/api/v1/session/standalone", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: wsId, actor: "Lead Reviewer" }),
    });
    expect(claimRes.status).toBe(200);
    const { sessionToken } = (await claimRes.json()) as { sessionToken: string };
    expect(sessionToken.startsWith("rvs1.")).toBe(true);

    // 3. Second unauthenticated claim on same workspace -> 403
    const reclaim = await exports.default.fetch("https://clearintake.example/api/v1/session/standalone", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: wsId }),
    });
    expect(reclaim.status).toBe(403);

    // 4. Create portal with reviewer session
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Reviewer-Token": sessionToken },
      body: JSON.stringify({
        workspaceId: wsId,
        templateId: "tpl_demo_vendor_coi_w9",
        clientName: "Dana Brooks",
        clientEntityName: "Summit Mechanical LLC",
      }),
    });
    expect(createRes.status).toBe(201);

    // 5. Unauthenticated overview MUST redact portal bearer token & URL path
    const unauthOverview = await exports.default.fetch(
      `https://clearintake.example/api/v1/workspace/${wsId}/overview`,
    );
    expect(unauthOverview.status).toBe(200);
    const unauthJson = (await unauthOverview.json()) as {
      portals: Array<{ token: string | null; portalUrlPath: string | null; redacted?: boolean }>;
    };
    expect(unauthJson.portals[0]?.token).toBeNull();
    expect(unauthJson.portals[0]?.portalUrlPath).toBeNull();
    expect(unauthJson.portals[0]?.redacted).toBe(true);

    // 6. Authenticated overview sees full portal link
    const authOverview = await exports.default.fetch(
      `https://clearintake.example/api/v1/workspace/${wsId}/overview`,
      { headers: { "X-Reviewer-Token": sessionToken } },
    );
    const authJson = (await authOverview.json()) as {
      portals: Array<{ token: string | null; portalUrlPath: string | null }>;
    };
    expect(authJson.portals[0]?.token).toMatch(/^ci1\./);
  });

  it("enforces client vs reviewer permissions on proposals, blocks self-approval, and checks CAS revision", async () => {
    const wsId = "ws-cas-rbac-test";
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: wsId,
        templateId: "tpl_demo_vendor_coi_w9",
        clientName: "Sam Carter",
        clientEntityName: "Carter Electrical LLC",
      }),
    });
    const { portal, reviewerSessionToken } = (await createRes.json()) as {
      portal: PortalSnapshot;
      reviewerSessionToken: string;
    };

    // Client logs exception -> exception_pending_review (does NOT count as completed, blocks finalize!)
    const clientExc = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/exception`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotId: "coi_acord25", reason: "Policy renewal is in underwriting this week." }),
      },
    );
    expect(clientExc.status).toBe(200);
    const excBody = (await clientExc.json()) as { portal: PortalSnapshot };
    expect(excBody.portal.slots.find((s) => s.slot.slotId === "coi_acord25")?.status).toBe("exception_pending_review");
    expect(excBody.portal.completedSlots).toBe(0);
    expect(excBody.portal.revision).toBe(2);

    // Sign a reviewer_waiver proposal from DO
    const stub = env.INTAKE_PORTAL_DO.getByName(wsId);
    const waiverProposalToken = await stub.signAdvisorProposal(wsId, {
      proposalId: "prp_waiver_1",
      action: "reviewer_waiver",
      workspaceId: wsId,
      portalId: portal.portalId,
      slotId: "coi_acord25",
      reason: "Approved 7-day COI binder waiver by Risk Officer.",
      expectedRevision: excBody.portal.revision,
    });

    // External client CANNOT apply reviewer_waiver even with the signed proposal token -> 403!
    const clientAttempt = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/apply-proposal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proposalToken: waiverProposalToken,
          expectedRevision: excBody.portal.revision,
        }),
      },
    );
    expect(clientAttempt.status).toBe(403);

    // Reviewer with stale revision -> 409 Conflict
    const staleAttempt = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/apply-proposal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Reviewer-Token": reviewerSessionToken },
        body: JSON.stringify({
          proposalToken: waiverProposalToken,
          expectedRevision: 1,
        }),
      },
    );
    expect(staleAttempt.status).toBe(409);

    // Reviewer with exact revision + idempotencyKey -> 200 OK & slot becomes exception_logged (completed!)
    const revAttempt = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/apply-proposal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Reviewer-Token": reviewerSessionToken },
        body: JSON.stringify({
          proposalToken: waiverProposalToken,
          expectedRevision: excBody.portal.revision,
          idempotencyKey: "idem_waiver_1",
        }),
      },
    );
    expect(revAttempt.status).toBe(200);
    const revBody = (await revAttempt.json()) as { portal: PortalSnapshot };
    expect(revBody.portal.slots.find((s) => s.slot.slotId === "coi_acord25")?.status).toBe("exception_logged");
    expect(revBody.portal.completedSlots).toBe(1);
    expect(revBody.portal.revision).toBe(3);

    // Idempotent replay of exact same key returns 200 without failing on revision 3!
    const replayAttempt = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/apply-proposal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Reviewer-Token": reviewerSessionToken },
        body: JSON.stringify({
          proposalToken: waiverProposalToken,
          expectedRevision: excBody.portal.revision,
          idempotencyKey: "idem_waiver_1",
        }),
      },
    );
    expect(replayAttempt.status).toBe(200);
  });

  it("isolates advisor rooms with opaque IDs, rejects unauthorized /agents/* requests and foreign origins", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-advisor-room-test",
        templateId: "tpl_demo_vendor_coi_w9",
        clientName: "Elena Park",
        clientEntityName: "Park Logistics LLC",
      }),
    });
    const { portal, reviewerSessionToken } = (await createRes.json()) as {
      portal: PortalSnapshot;
      reviewerSessionToken: string;
    };

    const clientSessRes = await exports.default.fetch("https://clearintake.example/api/v1/advisor/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "portal", portalToken: portal.token }),
    });
    const clientSess = (await clientSessRes.json()) as { roomId: string; advisorTicket: string; audience: string };
    expect(clientSess.audience).toBe("client");
    expect(clientSess.roomId).toMatch(/^client_[0-9a-f]{24}$/);
    expect(clientSess.roomId).not.toContain(portal.token);

    const reviewerSessRes = await exports.default.fetch("https://clearintake.example/api/v1/advisor/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Reviewer-Token": reviewerSessionToken },
      body: JSON.stringify({ mode: "portal", portalToken: portal.token }),
    });
    const revSess = (await reviewerSessRes.json()) as { roomId: string; advisorTicket: string; audience: string };
    expect(revSess.audience).toBe("reviewer");
    expect(revSess.roomId).toMatch(/^reviewer_[0-9a-f]{24}$/);
    expect(revSess.roomId).not.toBe(clientSess.roomId);

    // Direct /agents/* without ticket -> 401
    const noTicket = await exports.default.fetch(
      `https://clearintake.example/agents/intake-advisor/${clientSess.roomId}/get-messages`,
    );
    expect(noTicket.status).toBe(401);

    // Foreign browser Origin -> 403
    const badOrigin = await exports.default.fetch(
      `https://clearintake.example/agents/intake-advisor/${clientSess.roomId}/get-messages?ticket=${encodeURIComponent(clientSess.advisorTicket)}`,
      { headers: { Origin: "https://evil.example" } },
    );
    expect(badOrigin.status).toBe(403);
  });
});

describe("Pillar 3: Billable Deliverables (Formula-Live XLSX Round-Trip, CSV Safety, Follow-Up, Strict-CSP Audit HTML)", () => {
  it("generates a valid formula-live .xlsx tracker that round-trips cleanly through our independent XLSX parser", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-deliverables-test",
        templateId: "tpl_demo_vendor_coi_w9",
        clientName: "=cmd|' /C calc'!A0",
        clientEntityName: "Harbor Freight Works LLC",
      }),
    });
    const { portal, reviewerSessionToken } = (await createRes.json()) as {
      portal: PortalSnapshot;
      reviewerSessionToken: string;
    };

    // Upload valid W-9
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${portal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "signed_w9",
        filename: "w9.txt",
        contentText:
          "Form W-9\nLegal Name: Harbor Freight Works LLC\nEIN: 12-3456789\nSigned by: Maria Gomez\nDate Signed: 2026-10-12",
        forceDeterministic: true,
      }),
    });

    // 1. Download .xlsx via HTTP and round-trip through parseXlsxWorkbook!
    const xlsxRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/export/xlsx`,
      { headers: { "X-Reviewer-Token": reviewerSessionToken } },
    );
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers.get("Content-Type")).toContain("spreadsheetml.sheet");
    const xlsxBuf = await xlsxRes.arrayBuffer();
    const rawZipText = new TextDecoder("latin1").decode(xlsxBuf);
    expect(rawZipText).toContain('fullCalcOnLoad="1"');
    expect(rawZipText).toContain("COUNTIF(Checklist_Slots!");

    const parsed = await parseXlsxWorkbook(xlsxBuf);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.sheets.map((s) => s.name)).toEqual(["Summary", "Checklist_Slots", "Files_Audit"]);
      const summarySheet = parsed.sheets[0]!;
      expect(summarySheet.hasFormulaCells).toBe(true);
      expect(summarySheet.rows.some((r) => r.includes("Harbor Freight Works LLC"))).toBe(true);
    }

    // 2. CSV formula injection neutralization (leading =cmd... guarded with ')
    const csvRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/export/csv`,
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("'=cmd|");
    // Client view masks EIN to last-4
    expect(csvText).not.toContain("12-3456789");
    expect(csvText).toContain("6789");
    expect(sanitizeCsvCell("  =SUM(A1:A2)")).toBe("'  =SUM(A1:A2)");

    // 3. Follow-up email cites remaining slots
    const emailRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/export/followup`,
    );
    expect(emailRes.status).toBe(200);
    const emailText = await emailRes.text();
    expect(emailText).toContain("Harbor Freight Works LLC");
    expect(emailText).toContain("Active Certificate of Insurance (ACORD 25)");

    // 4. Compliance Audit HTML enforces strict CSP default-src 'none' and NO beacon.js
    const auditRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/export/audit-html`,
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(auditRes.headers.get("Cache-Control")).toBe("private, no-store");
    const auditHtml = await auditRes.text();
    expect(auditHtml).not.toContain("beacon.js");
    expect(auditHtml).toContain("MID-INTAKE DRAFT");
    expect(auditHtml).toContain("Harbor Freight Works LLC");
  });
});

describe("Adversarial Regression Gates (P0-01..P1-23)", () => {
  it("non-materializing overview allows claiming a brand-new workspace afterwards (P0-05)", async () => {
    const wsId = "ws-fresh-after-overview";
    const ov = await exports.default.fetch(`https://clearintake.example/api/v1/workspace/${wsId}/overview`);
    expect(ov.status).toBe(200);
    const claim = await exports.default.fetch("https://clearintake.example/api/v1/session/standalone", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: wsId }),
    });
    expect(claim.status).toBe(200);
  });

  it("recursively redacts raw EINs/IBANs from ALL nested fields of client upload responses (P0-01)", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-recursive-pii-check",
        templateId: "tpl_demo_vendor_coi_w9",
        clientName: "Taylor Reid",
        clientEntityName: "Reid Industrial LLC",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };
    const upRes = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${portal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "signed_w9",
        filename: "w9_12-3456789.txt",
        contentText:
          "Form W-9\nLegal Name: Reid Industrial LLC\nEIN: 12-3456789\nSigned by: Taylor Reid\nDate Signed: 2026-10-12",
        forceDeterministic: true,
      }),
    });
    expect(upRes.status).toBe(200);
    const rawJsonText = await upRes.text();
    expect(rawJsonText).not.toContain("12-3456789");
  });

  it("segments flattened multi-policy COI dates independently and rejects Certificate Holder spoofing (P0-09, P1-11)", () => {
    const flattened =
      "ACORD 25 CERTIFICATE OF LIABILITY INSURANCE Insured: Summit Works LLC Commercial General Liability Policy Eff: 2026-01-01 Policy Exp: 2028-01-01 Workers Compensation Policy Eff: 2023-01-01 Policy Exp: 2024-01-01";
    const policies = extractInsurancePolicies(flattened);
    expect(policies).toHaveLength(2);
    const gl = policies.find((p) => p.coverageType === "General Liability");
    const wc = policies.find((p) => p.coverageType === "Workers Compensation");
    expect(gl?.expirationDate).toBe("2028-01-01");
    expect(wc?.expirationDate).toBe("2024-01-01");

    const check = verifyPolicyExpiration({
      policies,
      requiredCoverageTypes: ["General Liability", "Workers Compensation"],
      referenceDateIso: "2026-12-26",
    });
    expect(check.passed).toBe(false);

    // Certificate Holder ONLY (no Insured line) MUST NOT match!
    const certHolderOnly = verifyEntityNameMatch({
      text: "ACORD 25\nCertificate Holder: Test Works LLC",
      expectedEntityName: "Test Works LLC",
    });
    expect(certHolderOnly.passed).toBe(false);
  });

  it("blocks reviewer denial language from auto-approving waivers and blocks cross-op idempotency replay (P0-07, P1-14)", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-chat-denial-idem",
        templateId: "tpl_demo_vendor_coi_w9",
        clientName: "Alex Rivera",
        clientEntityName: "Rivera Mechanical LLC",
      }),
    });
    const { portal, reviewerSessionToken } = (await createRes.json()) as {
      portal: PortalSnapshot;
      reviewerSessionToken: string;
    };

    const chatRes = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${portal.token}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Reviewer-Token": reviewerSessionToken },
      body: JSON.stringify({ message: "Do not waive the requirement.", forceDeterministic: true }),
    });
    expect(chatRes.status).toBe(200);
    const chatData = (await chatRes.json()) as { portal: PortalSnapshot; loggedException?: unknown };
    expect(chatData.loggedException).toBeUndefined();
    expect(chatData.portal.slots.every((s) => s.status === "pending")).toBe(true);

    // Commit upload with idempotency key, then attempt to reuse same key on finalize -> 409!
    const up = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${portal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "signed_w9",
        filename: "w9.txt",
        contentText: "Form W-9\nLegal Name: Rivera Mechanical LLC\nEIN: 12-3456789\nSigned by: Alex\nDate Signed: 2026-10-01",
        idempotencyKey: "shared-key-1",
        forceDeterministic: true,
      }),
    });
    expect(up.status).toBe(200);

    const finReuse = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${portal.token}/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idempotencyKey: "shared-key-1" }),
    });
    expect(finReuse.status).toBe(409);
  });

  it("isolates public Studio demo advisor sessions into distinct ephemeral rooms and rejects corrupt XLSX CRC (P1-19, P1-23)", async () => {
    const s1 = (await (
      await exports.default.fetch("https://clearintake.example/api/v1/advisor/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "studio" }),
      })
    ).json()) as { roomId: string; audience: string };
    const s2 = (await (
      await exports.default.fetch("https://clearintake.example/api/v1/advisor/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "studio" }),
      })
    ).json()) as { roomId: string; audience: string };
    expect(s1.audience).toBe("demo");
    expect(s2.audience).toBe("demo");
    expect(s1.roomId).not.toBe(s2.roomId);

    // Corrupt a byte inside a valid generated XLSX archive without updating CRC -> rejected!
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-crc-test",
        templateId: "tpl_demo_vendor_coi_w9",
        clientName: "Morgan Lee",
        clientEntityName: "Lee Logistics LLC",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };
    const validXlsx = buildReadinessTrackerXlsx(portal, "reviewer");
    const corrupted = new Uint8Array(validXlsx);
    // Flip a byte inside xl/worksheets/sheet1.xml payload without updating CRC
    const needle = new TextEncoder().encode("Lee Logistics LLC");
    let matchIdx = -1;
    for (let i = 0; i <= corrupted.length - needle.length; i++) {
      if (needle.every((b, j) => corrupted[i + j] === b)) {
        matchIdx = i;
        break;
      }
    }
    expect(matchIdx).toBeGreaterThan(0);
    corrupted[matchIdx] = corrupted[matchIdx]! ^ 0xff;
    const parsedCorrupt = await parseXlsxWorkbook(corrupted.buffer);
    expect(parsedCorrupt.ok).toBe(false);
  });

  it("masks VAT, underscore-delimited IBAN/EIN filenames, rejects Additional Insured COIs, and invalidates pageCount on unsupported/nested PDF filters", async () => {
    // 1. VAT (including ES, IE, lowercase, grouped) & underscore-delimited IBAN/EIN redaction
    expect(redactPiiForLlm("pay_gb82west12345698765432.pdf")).not.toContain("gb82west12345698765432");
    expect(redactPiiForLlm("W9_EIN_123456789.pdf")).not.toContain("123456789");
    expect(redactPiiForLlm("Valid DE VAT registration number (DE123456789).")).not.toContain("DE123456789");
    expect(redactPiiForLlm("ESB12345678")).not.toContain("ESB12345678");
    expect(redactPiiForLlm("IE1234567A")).not.toContain("IE1234567A");
    expect(redactPiiForLlm("de123456789")).not.toContain("de123456789");
    expect(redactPiiForLlm("VAT: DE 123 456 789")).not.toContain("123 456 789");

    // 2. Additional Insured & Additional Named Insured & COI heading cannot satisfy primary Insured
    expect(
      verifyEntityNameMatch({
        text: "COI\nAdditional Insured: Acme Services LLC",
        expectedEntityName: "Acme Services LLC",
      }).passed,
    ).toBe(false);
    expect(
      verifyEntityNameMatch({
        text: "ACORD 25 Additional Named Insured: Acme Services LLC",
        expectedEntityName: "Acme Services LLC",
      }).passed,
    ).toBe(false);
    const flattenedInsurer = verifyEntityNameMatch({
      text: "ACORD 25 Insured: Acme Services LLC Insurer A: Example Insurance",
      expectedEntityName: "Acme Services LLC",
    });
    expect(flattenedInsurer.passed).toBe(true);
    expect(flattenedInsurer.matchGrade).toBe("exact_legal");

    // 3. Unsupported ASCIIHexDecode, indirect /Filter 3 0 R, /DCTDecode image, & nested DecodeParms -> pageCount: null
    const indirectFilterPdf = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Filter 3 0 R /Length 4 >>\nstream\n4142\nendstream\nendobj\n%%EOF",
    );
    const indirectRes = await extractPdfText(indirectFilterPdf.buffer);
    expect(indirectRes.pageCount).toBeNull();
    expect(indirectRes.status).not.toBe("complete");

    const dctImagePdf = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Length 20 >>\nstream\nBT (Hello World) Tj ET\nendstream\nendobj\n3 0 obj << /Subtype /Image /Filter /DCTDecode /Length 4 >>\nstream\nFFFF\nendstream\nendobj\n%%EOF",
    );
    const dctRes = await extractPdfText(dctImagePdf.buffer);
    expect(dctRes.pageCount).toBeNull();
    expect(dctRes.status).not.toBe("complete");
  });
});

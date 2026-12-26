import { projectPortalSnapshot } from "./pii";
import type { PortalSnapshot } from "./types";

function escapeXml(raw: string): string {
  return raw
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Full OWASP CSV formula-injection neutralization + RFC-4180 quoting.
 * Protects against leading whitespace/tabs/CR/LF followed by =, +, -, @.
 */
export function sanitizeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? "" : String(raw);
  const strippedLeading = str.replace(/^[\s\u00A0\uFEFF]+/, "");
  const needsFormulaGuard =
    /^[=+\-@\t\r]/.test(str) || /^[=+\-@]/.test(strippedLeading);
  const safe = needsFormulaGuard ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Builds a monday.com Board-Ready Structured Import CSV.
 */
export function buildMondayImportCsv(
  rawSnapshot: PortalSnapshot,
  role: "client" | "reviewer",
): string {
  const snapshot = projectPortalSnapshot(rawSnapshot, role);
  const headers = [
    "Item Name",
    "Client Contact",
    "Checklist",
    "Intake Status",
    "Completion %",
    "Verified Tax ID",
    "Payout IBAN",
    "Closing Balance",
    "Signed Date",
    "COI Expiration",
    "Covered Months",
    "Missing / Deficiencies",
    "Exception Notes",
    "monday Board ID",
    "monday Item ID",
  ];

  const deficiencies = snapshot.slots
    .filter((s) => s.status !== "verified" && s.status !== "exception_logged")
    .map((s) => {
      if (s.missingMonthsSummary) return `${s.slot.title}: ${s.missingMonthsSummary}`;
      if (s.activeDecision?.decisionType === "flag_deficiency") {
        return `${s.slot.title}: ${s.activeDecision.reason}`;
      }
      if (s.status === "exception_pending_review") {
        return `${s.slot.title}: Pending reviewer approval (${s.activeDecision?.reason ?? s.exception?.reason ?? "client note"})`;
      }
      const failed = s.latestChecks.filter((c) => !c.passed).map((c) => c.summary);
      return failed.length > 0 ? `${s.slot.title}: ${failed.join("; ")}` : `${s.slot.title}: Pending upload`;
    })
    .join(" | ");

  const exceptions = snapshot.slots
    .filter((s) => s.exception || s.activeDecision?.decisionType === "reviewer_waiver")
    .map((s) => {
      const reason = s.activeDecision?.reason ?? s.exception?.reason ?? "";
      return `${s.slot.title}: ${reason}`;
    })
    .join(" | ");

  const allCoveredMonths = Array.from(
    new Set([
      ...(Array.isArray(snapshot.consolidatedFields.covered_months)
        ? snapshot.consolidatedFields.covered_months
        : []),
      ...snapshot.slots.flatMap((s) => s.aggregatedCoveredMonths),
    ]),
  ).sort();
  const coveredMonths = allCoveredMonths.join(", ");

  const balanceVal =
    snapshot.consolidatedFields.closing_balance !== null &&
    snapshot.consolidatedFields.closing_balance !== undefined
      ? `${snapshot.consolidatedFields.currency ? `${snapshot.consolidatedFields.currency} ` : ""}${snapshot.consolidatedFields.closing_balance}`
      : "";

  const row = [
    snapshot.clientEntityName,
    snapshot.clientName,
    snapshot.template.name,
    snapshot.status.replace(/_/g, " "),
    String(snapshot.completionPercent),
    snapshot.consolidatedFields.tax_id ?? "",
    snapshot.consolidatedFields.iban ?? "",
    balanceVal,
    snapshot.consolidatedFields.signed_date ?? "",
    snapshot.consolidatedFields.expiration_date ?? "",
    coveredMonths,
    deficiencies,
    exceptions,
    snapshot.mondayBoardId,
    snapshot.mondayItemId,
  ];

  return [
    headers.map(sanitizeCsvCell).join(","),
    row.map(sanitizeCsvCell).join(","),
  ].join("\r\n") + "\r\n";
}

/**
 * Builds a polite, ready-to-send client follow-up email citing exact verified items
 * and every remaining gap (missing months, failed checksums, expired COI, missing signatures).
 */
export function buildClientFollowUpEmail(
  rawSnapshot: PortalSnapshot,
  origin: string,
  role: "client" | "reviewer",
  options?: { includePortalLink?: boolean },
): string {
  const snapshot = projectPortalSnapshot(rawSnapshot, role);
  const verifiedSlots = snapshot.slots.filter(
    (s) => s.status === "verified" || s.status === "exception_logged",
  );
  const openSlots = snapshot.slots.filter(
    (s) => s.status !== "verified" && s.status !== "exception_logged",
  );

  const portalLink =
    options?.includePortalLink === false
      ? "[Direct Portal Upload Link — download from Deliverables bar]"
      : `${origin.replace(/\/+$/, "")}/p/${snapshot.token}`;
  const subject =
    openSlots.length === 0
      ? `Completed: ${snapshot.template.name} for ${snapshot.clientEntityName}`
      : `Action Needed (${openSlots.length} item${openSlots.length === 1 ? "" : "s"} remaining): ${snapshot.template.name} — ${snapshot.clientEntityName}`;

  const lines: string[] = [
    `Subject: ${subject}`,
    "",
    `Hi ${snapshot.clientName},`,
    "",
  ];

  if (openSlots.length === 0) {
    lines.push(
      `Thank you — all ${snapshot.totalRequiredSlots} required items in your ${snapshot.template.name} packet for ${snapshot.clientEntityName} are now verified and ready for onboarding.`,
      "",
      `Portal summary link: ${portalLink}`,
    );
  } else {
    lines.push(
      `We reviewed your onboarding packet (${snapshot.template.name}) for ${snapshot.clientEntityName}. Current progress: ${snapshot.completedSlots} of ${snapshot.totalRequiredSlots} required items complete (${snapshot.completionPercent}%).`,
      "",
    );
    if (verifiedSlots.length > 0) {
      lines.push("Already verified / accounted for:");
      for (const s of verifiedSlots) {
        lines.push(`  - [OK] ${s.slot.title}`);
      }
      lines.push("");
    }
    lines.push("Still needed to complete your onboarding:");
    for (const s of openSlots) {
      let detail = "Please upload this document.";
      if (s.missingMonthsSummary) {
        detail = `Missing statement months: ${s.missingMonthsSummary} (verified so far: ${s.aggregatedCoveredMonths.join(", ") || "none"}).`;
      } else if (s.activeDecision?.decisionType === "flag_deficiency") {
        detail = `Reviewer note: ${s.activeDecision.reason}`;
      } else if (s.status === "exception_pending_review") {
        detail = `Your explanation ("${s.activeDecision?.reason ?? s.exception?.reason ?? ""}") is pending reviewer sign-off.`;
      } else {
        const failed = s.latestChecks.filter((c) => !c.passed).map((c) => c.summary);
        if (failed.length > 0) detail = failed.join(" ");
      }
      lines.push(`  - [ACTION NEEDED] ${s.slot.title}: ${detail}`);
    }
    lines.push(
      "",
      `Upload directly (no login required): ${portalLink}`,
      "",
      "If any requested document does not exist (for example, an account closed mid-period), let us know in the portal assistant so we can review and log a waiver.",
    );
  }

  lines.push("", "Best regards,", "Client Onboarding Team");
  return lines.join("\n");
}

/**
 * Pure-TS IEEE 802.3 CRC-32 and uncompressed ZIP writer for generating valid OOXML .xlsx packages.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(files: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);
    const crc = crc32(dataBytes);

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0x5421, true); // mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

function colLetter(idx: number): string {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function inlineStrCell(ref: string, text: string, styleIdx?: number): string {
  const sAttr = styleIdx !== undefined ? ` s="${styleIdx}"` : "";
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

function numCell(ref: string, val: number, styleIdx?: number): string {
  const sAttr = styleIdx !== undefined ? ` s="${styleIdx}"` : "";
  return `<c r="${ref}"${sAttr}><v>${Number.isFinite(val) ? val : 0}</v></c>`;
}

function formulaCell(ref: string, formula: string, cachedVal: string | number, isText = false, styleIdx?: number): string {
  const sAttr = styleIdx !== undefined ? ` s="${styleIdx}"` : "";
  const tAttr = isText ? ` t="str"` : "";
  return `<c r="${ref}"${tAttr}${sAttr}><f>${escapeXml(formula)}</f><v>${escapeXml(String(cachedVal))}</v></c>`;
}

/**
 * Generates a formula-live, valid OOXML `.xlsx` Client Intake Readiness & Deficiency Tracker
 * with cached values and `<calcPr fullCalcOnLoad="1"/>`.
 */
export function buildReadinessTrackerXlsx(
  rawSnapshot: PortalSnapshot,
  role: "client" | "reviewer",
): Uint8Array {
  const snapshot = projectPortalSnapshot(rawSnapshot, role);
  const slotLastRow = Math.max(2, snapshot.slots.length + 1);
  const readinessLabel =
    snapshot.totalRequiredSlots === 0 || snapshot.completedSlots >= snapshot.totalRequiredSlots
      ? "READY FOR HANDOFF"
      : "ACTION REQUIRED";

  // Sheet 1: Summary (with live Excel formulas + cached values)
  const summaryRows: string[] = [
    `<row r="1">${inlineStrCell("A1", "ClearIntake Client Readiness & Deficiency Tracker", 1)}${inlineStrCell("B1", snapshot.status === "finalized" ? "FINALIZED PACKET" : "MID-INTAKE TRACKER", 1)}</row>`,
    `<row r="2">${inlineStrCell("A2", "Client Entity")}${inlineStrCell("B2", snapshot.clientEntityName)}</row>`,
    `<row r="3">${inlineStrCell("A3", "Client Contact")}${inlineStrCell("B3", snapshot.clientName)}</row>`,
    `<row r="4">${inlineStrCell("A4", "Checklist")}${inlineStrCell("B4", snapshot.template.name)}</row>`,
    `<row r="5">${inlineStrCell("A5", "monday.com Board / Item")}${inlineStrCell("B5", `${snapshot.mondayBoardId} / ${snapshot.mondayItemId}`)}</row>`,
    `<row r="6">${inlineStrCell("A6", "Required Document Slots")}${formulaCell("B6", `COUNTIF(Checklist_Slots!B2:B${slotLastRow},"Yes")`, snapshot.totalRequiredSlots)}</row>`,
    `<row r="7">${inlineStrCell("A7", "Verified or Reviewer-Waived Slots")}${formulaCell("B7", `COUNTIFS(Checklist_Slots!B2:B${slotLastRow},"Yes",Checklist_Slots!C2:C${slotLastRow},"verified")+COUNTIFS(Checklist_Slots!B2:B${slotLastRow},"Yes",Checklist_Slots!C2:C${slotLastRow},"exception_logged")`, snapshot.completedSlots)}</row>`,
    `<row r="8">${inlineStrCell("A8", "Completion %")}${formulaCell("B8", "IF(B6=0,100,ROUND((B7/B6)*100,0))", snapshot.completionPercent)}</row>`,
    `<row r="9">${inlineStrCell("A9", "Overall Readiness")}${formulaCell("B9", 'IF(B6=B7,"READY FOR HANDOFF","ACTION REQUIRED")', readinessLabel, true)}</row>`,
    `<row r="10">${inlineStrCell("A10", "Verified Tax ID")}${inlineStrCell("B10", String(snapshot.consolidatedFields.tax_id ?? ""))}</row>`,
    `<row r="11">${inlineStrCell("A11", "COI Earliest Expiration")}${inlineStrCell("B11", String(snapshot.consolidatedFields.expiration_date ?? ""))}</row>`,
    `<row r="12">${inlineStrCell("A12", "Total Closing Balance")}${
      typeof snapshot.consolidatedFields.closing_balance === "number"
        ? numCell("B12", snapshot.consolidatedFields.closing_balance)
        : inlineStrCell("B12", "")
    }</row>`,
  ];
  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:B12"/>
  <sheetData>${summaryRows.join("")}</sheetData>
</worksheet>`;

  // Sheet 2: Checklist_Slots
  const slotHeaders = [
    "Slot Title",
    "Required",
    "Status",
    "Covered Months",
    "Missing Months",
    "Verified Tax ID",
    "COI Expiration",
    "Deficiency / Exception Notes",
  ];
  const slotRows: string[] = [
    `<row r="1">${slotHeaders.map((h, i) => inlineStrCell(`${colLetter(i)}1`, h, 1)).join("")}</row>`,
  ];
  snapshot.slots.forEach((s, idx) => {
    const r = idx + 2;
    const notes =
      s.activeDecision?.reason ??
      s.exception?.reason ??
      s.missingMonthsSummary ??
      s.latestChecks.filter((c) => !c.passed).map((c) => c.summary).join("; ") ??
      "";
    const vals = [
      s.slot.title,
      s.slot.required ? "Yes" : "No",
      s.status,
      s.aggregatedCoveredMonths.join(", "),
      s.missingMonths.join(", "),
      s.extracted.taxId ?? "",
      s.extracted.expirationDate ?? "",
      notes,
    ];
    slotRows.push(
      `<row r="${r}">${vals.map((v, i) => inlineStrCell(`${colLetter(i)}${r}`, v)).join("")}</row>`,
    );
  });
  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:H${slotLastRow}"/>
  <sheetData>${slotRows.join("")}</sheetData>
</worksheet>`;

  // Sheet 3: Files_Audit
  const fileHeaders = [
    "Slot",
    "Original Filename",
    "Canonical Packet Name",
    "Status",
    "Hash Basis",
    "SHA-256 Prefix",
    "Checks Passed",
    "Uploaded At",
  ];
  const fileRows: string[] = [
    `<row r="1">${fileHeaders.map((h, i) => inlineStrCell(`${colLetter(i)}1`, h, 1)).join("")}</row>`,
  ];
  let fileRowIdx = 2;
  for (const s of snapshot.slots) {
    for (const u of s.uploads) {
      const passedCount = u.checks.filter((c) => c.passed).length;
      const vals = [
        s.slot.title,
        u.originalFilename,
        u.renamedFilename,
        u.verificationStatus,
        u.hashBasis ?? "extracted_text",
        u.contentSha256.slice(0, 16),
        `${passedCount}/${u.checks.length}`,
        u.createdAt,
      ];
      fileRows.push(
        `<row r="${fileRowIdx}">${vals.map((v, i) => inlineStrCell(`${colLetter(i)}${fileRowIdx}`, v)).join("")}</row>`,
      );
      fileRowIdx++;
    }
  }
  const sheet3LastRow = Math.max(1, fileRowIdx - 1);
  const sheet3Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:H${sheet3LastRow}"/>
  <sheetData>${fileRows.join("")}</sheetData>
</worksheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Checklist_Slots" sheetId="2" r:id="rId2"/>
    <sheet name="Files_Audit" sheetId="3" r:id="rId3"/>
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
</styleSheet>`;

  return buildZipArchive([
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: rootRelsXml },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
    { name: "xl/styles.xml", content: stylesXml },
    { name: "xl/worksheets/sheet1.xml", content: sheet1Xml },
    { name: "xl/worksheets/sheet2.xml", content: sheet2Xml },
    { name: "xl/worksheets/sheet3.xml", content: sheet3Xml },
  ]);
}

/**
 * Builds a standalone printable Compliance Verification Audit Packet (.html)
 * with embedded restrictive CSP for offline safety and zero scripts.
 */
export function buildComplianceAuditHtml(
  rawSnapshot: PortalSnapshot,
  role: "client" | "reviewer",
): string {
  const snapshot = projectPortalSnapshot(rawSnapshot, role);
  const isFinalized = snapshot.status === "finalized";
  const badgeText = isFinalized ? "FINALIZED COMPLIANCE PACKET" : "MID-INTAKE DRAFT — NOT FINALIZED";

  const slotsHtml = snapshot.slots
    .map((s) => {
      const uploadsRows =
        s.uploads.length === 0
          ? "<p class='muted'>No documents uploaded for this slot yet.</p>"
          : s.uploads
              .map(
                (u) => `<div class="doc-box">
                  <div class="doc-meta">
                    <strong>${escapeHtml(u.originalFilename)}</strong> &rarr; <code>${escapeHtml(u.renamedFilename)}</code>
                    <span>Status: ${escapeHtml(u.verificationStatus)}</span>
                    <span>Hash (${escapeHtml(u.hashBasis ?? "extracted_text")}): <code>${escapeHtml(u.contentSha256.slice(0, 20))}...</code></span>
                  </div>
                  <ul>
                    ${u.checks
                      .map(
                        (c) =>
                          `<li class="${c.passed ? "pass" : "fail"}">${c.passed ? "PASS" : "FAIL"} — <strong>${escapeHtml(c.check)}:</strong> ${escapeHtml(c.summary)}</li>`,
                      )
                      .join("")}
                  </ul>
                </div>`,
              )
              .join("");

      const decisionHtml = s.activeDecision
        ? `<div class="decision-box">
            <strong>Authoritative Decision (${escapeHtml(s.activeDecision.decisionType)}):</strong>
            ${escapeHtml(s.activeDecision.reason)} — by ${escapeHtml(s.activeDecision.actorName)} (${escapeHtml(s.activeDecision.actorRole)}) at ${escapeHtml(s.activeDecision.createdAt)}
          </div>`
        : s.exception
          ? `<div class="decision-box"><strong>Exception Note:</strong> ${escapeHtml(s.exception.reason)} (by ${escapeHtml(s.exception.reportedBy)})</div>`
          : "";

      return `<section class="slot">
        <div class="slot-head">
          <h2>${escapeHtml(s.slot.title)}</h2>
          <span class="pill pill-${escapeHtml(s.status)}">${escapeHtml(s.status.replace(/_/g, " "))}</span>
        </div>
        ${decisionHtml}
        ${uploadsRows}
      </section>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Compliance Verification Audit — ${escapeHtml(snapshot.clientEntityName)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; margin: 2rem auto; max-width: 920px; padding: 0 1.25rem; line-height: 1.5; }
    header { border-bottom: 2px solid #1e293b; padding-bottom: 1rem; margin-bottom: 1.5rem; }
    .badge { display: inline-block; padding: 0.25rem 0.65rem; border-radius: 4px; font-size: 0.78rem; font-weight: 700; background: ${isFinalized ? "#dcfce7" : "#fef3c7"}; color: ${isFinalized ? "#166534" : "#92400e"}; }
    .meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0.75rem; background: #f8fafc; border: 1px solid #cbd5e1; padding: 1rem; border-radius: 8px; margin-bottom: 1.5rem; }
    .slot { border: 1px solid #cbd5e1; border-radius: 8px; padding: 1rem; margin-bottom: 1rem; page-break-inside: avoid; }
    .slot-head { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 0.5rem; }
    .slot-head h2 { margin: 0; font-size: 1.05rem; }
    .pill { font-size: 0.78rem; font-weight: 600; padding: 0.2rem 0.55rem; border-radius: 999px; background: #e2e8f0; text-transform: uppercase; }
    .pill-verified { background: #dcfce7; color: #166534; }
    .pill-needs_attention { background: #fee2e2; color: #991b1b; }
    .pill-exception_logged { background: #e0e7ff; color: #3730a3; }
    .pill-exception_pending_review { background: #fef3c7; color: #92400e; }
    .doc-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 0.75rem; margin-top: 0.65rem; }
    .doc-meta { display: flex; flex-wrap: wrap; gap: 0.75rem; font-size: 0.85rem; margin-bottom: 0.4rem; }
    .decision-box { background: #fffbeb; border-left: 3px solid #d97706; padding: 0.6rem 0.75rem; margin: 0.5rem 0; font-size: 0.88rem; }
    .pass { color: #15803d; }
    .fail { color: #b91c1c; }
    .muted { color: #64748b; font-size: 0.9rem; }
    code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.84em; }
    @media print { body { margin: 0.5in; } }
  </style>
</head>
<body>
  <header>
    <span class="badge">${badgeText}</span>
    <h1>Compliance Verification Audit Packet</h1>
    <p class="muted">Entity: <strong>${escapeHtml(snapshot.clientEntityName)}</strong> · Contact: ${escapeHtml(snapshot.clientName)} · Checklist: ${escapeHtml(snapshot.template.name)} · Revision #${snapshot.revision}</p>
  </header>
  <section class="meta-grid">
    <div><strong>Completion</strong><br>${snapshot.completedSlots} / ${snapshot.totalRequiredSlots} required (${snapshot.completionPercent}%)</div>
    <div><strong>monday.com Board / Item</strong><br><code>${escapeHtml(snapshot.mondayBoardId)} / ${escapeHtml(snapshot.mondayItemId)}</code></div>
    <div><strong>Verified Tax ID</strong><br><code>${escapeHtml(String(snapshot.consolidatedFields.tax_id ?? "—"))}</code></div>
    <div><strong>COI Expiration</strong><br><code>${escapeHtml(String(snapshot.consolidatedFields.expiration_date ?? "—"))}</code></div>
    <div><strong>View Role</strong><br>${role === "reviewer" ? "Authenticated Reviewer (Full)" : "Client View (Identifiers Masked)"}</div>
  </section>
  ${slotsHtml}
</body>
</html>`;
}

export function buildAuditHtmlResponse(html: string, filename: string): Response {
  const safeName = filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96) || "compliance_audit.html";
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
    },
  });
}

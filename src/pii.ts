import type {
  CheckFinding,
  PortalDecisionRecord,
  PortalDocumentRecord,
  PortalSnapshot,
} from "./types";

/**
 * Masks an identifier keeping only the last 4 visible alphanumeric characters.
 */
export function maskIdentifierLast4(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 4) return "****";
  const tail = trimmed.slice(-4);
  return `${"*".repeat(Math.min(12, trimmed.length - 4))}${tail}`;
}

/**
 * Comprehensive PII & credential redactor applied BEFORE sending text to any LLM,
 * storing content previews / chat transcripts, or projecting client-facing responses.
 */
export function redactPiiForLlm(raw: string): string {
  if (!raw) return "";
  let out = raw;

  // 0. Portal bearer tokens (never leak into model context or transcripts)
  out = out.replace(
    /\bci1\.[A-Za-z0-9_-]+\.ptl_[0-9a-f]{16}\.[0-9a-f]{64}\b/gi,
    "[REDACTED-PORTAL-TOKEN]",
  );

  // 1. US SSNs: hyphenated/spaced/Unicode-dashed 3-2-4 or labeled 9 digits
  out = out.replace(
    /\b(?:SSN|Social\s+Security(?:\s+Number)?)\s*[:#-]?\s*[0-9]{3}[\s\-\u2010-\u2015]?[0-9]{2}[\s\-\u2010-\u2015]?[0-9]{4}\b/gi,
    "[REDACTED-SSN]",
  );
  out = out.replace(
    /(?<![0-9-])([0-9]{3}[\-\u2010-\u2015][0-9]{2}[\-\u2010-\u2015][0-9]{4})(?![0-9-])/g,
    "[REDACTED-SSN]",
  );

  // 2. Bank Account & Routing / ABA Numbers
  out = out.replace(
    /\b((?:Bank\s+)?Account\s*(?:No\.?|Number|#)?|Acct\s*(?:No\.?|#)?)\s*[:#-]?\s*([0-9][0-9\s\-]{5,18}[0-9])\b/gi,
    (_m, label: string, num: string) =>
      `${label}: [REDACTED-ACCT-${num.replace(/\D/g, "").slice(-4)}]`,
  );
  out = out.replace(
    /\b((?:ABA|Routing|Transit)\s*(?:No\.?|Number|#)?)\s*[:#-]?\s*([0-9]{9})\b/gi,
    (_m, label: string) => `${label}: [REDACTED-ROUTING]`,
  );

  // 3. Passport & Driver's License numbers
  out = out.replace(
    /\b((?:Passport|Driver'?s?\s+Licen[cs]e|DL)\s*(?:No\.?|Number|#)?)\s*[:#-]?\s*([A-Z0-9\-]{5,18})\b/gi,
    (_m, label: string) => `${label}: [REDACTED-ID]`,
  );

  // 4. IBAN (case-insensitive, contiguous or grouped, including underscore-delimited filenames)
  out = out.replace(
    /(?<![A-Za-z0-9])([A-Za-z]{2}[0-9]{2}(?:[\s\-\u2010-\u2015]?[A-Za-z0-9]{2,4}){3,8})(?![A-Za-z0-9])/g,
    (match: string) => {
      const compact = match.replace(/[\s\-\u2010-\u2015]/g, "");
      if (compact.length < 15 || compact.length > 34) return match;
      return `${compact.slice(0, 2).toUpperCase()}**...${compact.slice(-4).toUpperCase()}`;
    },
  );

  // 5. GSTIN (15 chars, contiguous or separated)
  out = out.replace(
    /(?<![A-Za-z0-9])([0-9]{2}[\s\-\u2010-\u2015]?[A-Za-z]{5}[\s\-\u2010-\u2015]?[0-9]{4}[\s\-\u2010-\u2015]?[A-Za-z][\s\-\u2010-\u2015]?[1-9A-Za-z][\s\-\u2010-\u2015]?[Zz][\s\-\u2010-\u2015]?[0-9A-Za-z])(?![A-Za-z0-9])/g,
    (m: string) => {
      const compact = m.replace(/[\s\-\u2010-\u2015]/g, "").toUpperCase();
      return `GSTIN:${maskIdentifierLast4(compact)}`;
    },
  );

  // 6. Indian PAN (10 chars)
  out = out.replace(
    /(?<![A-Za-z0-9])([A-Za-z]{5}[0-9]{4}[A-Za-z])(?![A-Za-z0-9])/g,
    (m: string) => `PAN:${maskIdentifierLast4(m.toUpperCase())}`,
  );

  // 7. US EIN (labeled 9-digit with spaces/hyphens/underscores OR hyphenated XX-XXXXXXX)
  out = out.replace(
    /(?<![A-Za-z0-9])((?:US[\s_]+)?(?:EIN|Employer\s+Identification(?:\s+Number)?|Tax[\s_]*ID|FEIN))[\s_:#-]*([0-9]{2}[\s_\-\u2010-\u2015]?[0-9]{7})(?![0-9])/gi,
    (_m, label: string, val: string) => `${label}: EIN:${maskIdentifierLast4(val)}`,
  );
  out = out.replace(
    /(?<![0-9-])([0-9]{2}[\-\u2010-\u2015][0-9]{7})(?![0-9-])/g,
    (m: string) => `EIN:${maskIdentifierLast4(m)}`,
  );

  // 8. Labeled or bare EU/UK VAT (aligned with validateVAT country formats, case-insensitive, grouped)
  out = out.replace(
    /(?<![A-Za-z0-9])(VAT(?:[\s_]*(?:ID|No|Number|Reg))?)[\s_:#-]*([A-Za-z]{2}(?:[\s.-]?[A-Za-z0-9]){6,14})(?![A-Za-z0-9])/gi,
    (_m, label: string, val: string) => {
      const compact = val.replace(/[\s.-]/g, "").toUpperCase();
      return `${label}: VAT:${maskIdentifierLast4(compact)}`;
    },
  );
  out = out.replace(
    /(?<![A-Za-z0-9])((?:ATU[0-9]{8}|BE[01][0-9]{9}|DE[0-9]{9}|DK[0-9]{8}|ES[A-Za-z0-9][0-9]{7}[A-Za-z0-9]|FI[0-9]{8}|FR[A-HJ-NP-Za-hj-np-z0-9]{2}[0-9]{9}|GB(?:[0-9]{9}|[0-9]{12}|GD[0-9]{3}|HA[0-9]{3})|IE[0-9]{7}[A-Wa-w][A-Ia-i]?|IT[0-9]{11}|LU[0-9]{8}|NL[0-9]{9}B[0-9]{2}|PL[0-9]{10}|PT[0-9]{9}|SE[0-9]{12}|XI(?:[0-9]{9}|[0-9]{12})))(?![A-Za-z0-9])/gi,
    (m: string) => `VAT:${maskIdentifierLast4(m.toUpperCase())}`,
  );

  return out;
}

/**
 * Redacts PII in a content preview BEFORE truncation so partial sensitive numbers
 * are never left exposed at the truncation boundary.
 */
export function buildSafeContentPreview(rawText: string, maxLen = 320): string {
  return redactPiiForLlm(rawText).trim().slice(0, maxLen);
}

function maskKnownSecrets(text: string, knownIds: string[]): string {
  let out = redactPiiForLlm(text);
  for (const id of knownIds) {
    if (id && id.length > 4 && out.includes(id)) {
      out = out.split(id).join(maskIdentifierLast4(id));
    }
  }
  return out;
}

function projectCheckFinding(c: CheckFinding, knownIds: string[] = []): CheckFinding {
  return {
    ...c,
    summary: maskKnownSecrets(c.summary, knownIds),
    details: c.details
      ? Object.fromEntries(
          Object.entries(c.details).map(([k, val]) => {
            if (typeof val === "string") {
              if (k === "value" || k === "failedCandidate") {
                return [k, maskIdentifierLast4(val)];
              }
              return [k, maskKnownSecrets(val, knownIds)];
            }
            if (Array.isArray(val)) {
              if (k === "allVerifiedIds") {
                return [k, val.map((item) => maskIdentifierLast4(String(item)))];
              }
              return [k, val.map((item) => maskKnownSecrets(String(item), knownIds))];
            }
            return [k, val];
          }),
        )
      : undefined,
  };
}

function projectDecisionRecord(d: PortalDecisionRecord): PortalDecisionRecord {
  return {
    ...d,
    reason: redactPiiForLlm(d.reason),
    overrideFields: d.overrideFields
      ? {
          ...d.overrideFields,
          taxId: d.overrideFields.taxId ? maskIdentifierLast4(d.overrideFields.taxId) : undefined,
        }
      : undefined,
  };
}

export function projectDocumentRecord(
  u: PortalDocumentRecord,
  role: "client" | "reviewer",
): PortalDocumentRecord {
  if (role === "reviewer") return u;
  const knownIds = [u.extracted.taxId, u.extracted.iban].filter(
    (v): v is string => typeof v === "string" && v.length > 4,
  );
  return {
    ...u,
    originalFilename: maskKnownSecrets(u.originalFilename, knownIds),
    renamedFilename: maskKnownSecrets(u.renamedFilename, knownIds),
    contentPreview: maskKnownSecrets(u.contentPreview, knownIds),
    aiInspectionNote: u.aiInspectionNote ? maskKnownSecrets(u.aiInspectionNote, knownIds) : undefined,
    extracted: {
      ...u.extracted,
      taxId: u.extracted.taxId ? maskIdentifierLast4(u.extracted.taxId) : undefined,
      iban: u.extracted.iban ? maskIdentifierLast4(u.extracted.iban) : undefined,
    },
    checks: u.checks.map((c) => projectCheckFinding(c, knownIds)),
  };
}

/**
 * Uniform role-aware projection for PortalSnapshot across snapshots, packets,
 * mutations, SSR pages, and exports.
 * - "reviewer": full authoritative compliance data (strips raw webhook secrets).
 * - "client": explicitly projects EVERY nested upload, latestChecks, decisions,
 *   filenames, consolidatedFields, packet items, and mondaySync receipt (stripping
 *   remoteResponseJson and webhookDelivered).
 */
export function projectPortalSnapshot(
  snapshot: PortalSnapshot,
  role: "client" | "reviewer",
): PortalSnapshot {
  if (role === "reviewer") {
    return snapshot;
  }

  const maskTax = (v?: string) => (v ? maskIdentifierLast4(v) : v);

  const allKnownIds: string[] = [];
  if (typeof snapshot.consolidatedFields.tax_id === "string") allKnownIds.push(snapshot.consolidatedFields.tax_id);
  if (typeof snapshot.consolidatedFields.iban === "string") allKnownIds.push(snapshot.consolidatedFields.iban);
  for (const s of snapshot.slots) {
    if (s.extracted.taxId) allKnownIds.push(s.extracted.taxId);
    if (s.extracted.iban) allKnownIds.push(s.extracted.iban);
    for (const u of s.uploads) {
      if (u.extracted.taxId) allKnownIds.push(u.extracted.taxId);
      if (u.extracted.iban) allKnownIds.push(u.extracted.iban);
    }
  }

  const slots = snapshot.slots.map((s) => ({
    ...s,
    extracted: {
      ...s.extracted,
      taxId: maskTax(s.extracted.taxId),
      iban: maskTax(s.extracted.iban),
    },
    uploads: s.uploads.map((u) => projectDocumentRecord(u, "client")),
    latestChecks: s.latestChecks.map((c) => projectCheckFinding(c, allKnownIds)),
    activeDecision: s.activeDecision ? projectDecisionRecord(s.activeDecision) : null,
    decisions: s.decisions ? s.decisions.map(projectDecisionRecord) : undefined,
    exception: s.exception
      ? { ...s.exception, reason: maskKnownSecrets(s.exception.reason, allKnownIds) }
      : null,
  }));

  const consolidatedFields = {
    ...snapshot.consolidatedFields,
    tax_id:
      typeof snapshot.consolidatedFields.tax_id === "string"
        ? maskIdentifierLast4(snapshot.consolidatedFields.tax_id)
        : snapshot.consolidatedFields.tax_id,
    iban:
      typeof snapshot.consolidatedFields.iban === "string"
        ? maskIdentifierLast4(snapshot.consolidatedFields.iban)
        : snapshot.consolidatedFields.iban,
  };

  const projectSync = (sync: NonNullable<PortalSnapshot["mondaySync"]>) => ({
    syncedAt: sync.syncedAt,
    mode: sync.mode,
    boardId: sync.boardId,
    itemId: sync.itemId,
    summaryUpdateBody: redactPiiForLlm(sync.summaryUpdateBody),
    columnValuesUpdated: Object.fromEntries(
      Object.entries(sync.columnValuesUpdated).map(([k, v]) => [
        k,
        typeof v === "string" ? redactPiiForLlm(v) : v,
      ]),
    ),
    mutations: sync.mutations.map((m) => ({
      ...m,
      variables: Object.fromEntries(
        Object.entries(m.variables).map(([k, v]) => [k, redactPiiForLlm(v)]),
      ),
    })),
  });

  const packet = snapshot.packet
    ? {
        ...snapshot.packet,
        consolidatedFields,
        items: snapshot.packet.items.map((item) => ({
          ...item,
          canonicalFilenames: item.canonicalFilenames.map(redactPiiForLlm),
          exceptionReason: item.exceptionReason ? redactPiiForLlm(item.exceptionReason) : undefined,
          extracted: {
            ...item.extracted,
            taxId: maskTax(item.extracted.taxId),
            iban: maskTax(item.extracted.iban),
          },
        })),
        mondaySync: projectSync(snapshot.packet.mondaySync),
      }
    : null;

  const mondaySync = packet?.mondaySync ?? (snapshot.mondaySync ? projectSync(snapshot.mondaySync) : null);

  const chatMessages = snapshot.chatMessages.map((m) => ({
    ...m,
    content: maskKnownSecrets(m.content, allKnownIds),
  }));

  return {
    ...snapshot,
    slots,
    consolidatedFields,
    chatMessages,
    packet,
    mondaySync,
  };
}

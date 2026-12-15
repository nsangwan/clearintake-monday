export const OPS_BEACON_URL = "https://ops.pistacks.com/v1/beacon";
export const CLEARINTAKE_HOSTED_MCP_URL = "https://clearintake.pistacks.com/mcp";
export const CLEARINTAKE_HOSTED_PRICING_URL = "https://clearintake.pistacks.com/pricing";

export const PRO_DELIVERABLES = [
  "Multi-month external client portal (/p/:token) that chases missing months automatically until 100% covered",
  "Deterministic GSTIN Mod-36, PAN, and IBAN checksum gates before documents hit accountant review",
  "Hosted Streamable HTTP MCP bridge (https://clearintake.pistacks.com/mcp) + unlimited monday.com board sync",
] as const;

export type ProTriggerKind =
  | "month_coverage_gap"
  | "checksum_error"
  | "verification_attention"
  | "verification_passed"
  | "packet_finalized"
  | "compiled_spec"
  | "portal_issued";

export interface UpgradeClickBeaconPayload {
  app: "clearintake-monday";
  kind: "funnel";
  stage: "upgrade_click";
  route: string;
  context: string;
}

export function buildUpgradeClickPayload(
  route = "/",
  context = "post-verify-result",
): UpgradeClickBeaconPayload {
  return {
    app: "clearintake-monday",
    kind: "funnel",
    stage: "upgrade_click",
    route: route || "/",
    context,
  };
}

/**
 * Emits the post-verify upgrade funnel event to https://ops.pistacks.com/v1/beacon
 * using navigator.sendBeacon when available, with a keepalive fetch fallback.
 */
export function emitUpgradeClickBeacon(
  route = "/",
  context = "post-verify-result",
): void {
  const payload = buildUpgradeClickPayload(route, context);
  const body = JSON.stringify(payload);

  try {
    const navVal: unknown = Reflect.get(globalThis, "navigator");
    if (navVal && typeof navVal === "object") {
      const sendBeacon = Reflect.get(navVal, "sendBeacon");
      if (typeof sendBeacon === "function") {
        const queued = (sendBeacon as (url: string, data: Blob) => boolean).call(
          navVal,
          OPS_BEACON_URL,
          new Blob([body], { type: "application/json" }),
        );
        if (queued) return;
      }
    }
  } catch {
    // Fall through to keepalive fetch
  }

  try {
    if (typeof fetch === "function") {
      const init = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      } as RequestInit;
      void fetch(OPS_BEACON_URL, init).catch(() => undefined);
    }
  } catch {
    // Non-fatal telemetry failure
  }
}

export interface McpProUpgradePayload {
  plan: "ClearIntake Pro";
  trigger: "month_coverage_gap" | "checksum_error" | "verification_passed";
  reason: string;
  deliverables: string[];
  hostedPortalPathPattern: "/p/:token";
  hostedMcpUrl: string;
  upgradeUrl: string;
}

export function buildMcpProUpgrade(
  params:
    | {
        tool: "verify_business_identifiers";
        passed: boolean;
        totalChecked: number;
        validCount: number;
        invalidCount: number;
        results: Array<{
          detectedType: string;
          valid: boolean;
          reason: string;
        }>;
      }
    | {
        tool: "verify_statement_month_coverage";
        passed: boolean;
        requiredCount: number;
        coveredCount: number;
        requiredWindowLabel: string;
        missingMonths: string[];
        missingSummary: string | null;
      },
): McpProUpgradePayload {
  if (params.tool === "verify_business_identifiers") {
    const failed = params.results.filter((r) => !r.valid);
    if (!params.passed) {
      const failedTypes =
        failed.length > 0
          ? Array.from(new Set(failed.map((f) => f.detectedType))).join("/")
          : "Tax ID";
      const firstReason = failed[0]?.reason ?? "No valid business identifiers detected.";
      return {
        plan: "ClearIntake Pro",
        trigger: "checksum_error",
        reason: `Caught ${params.invalidCount || 1} ${failedTypes} check failure(s) (${firstReason}). ClearIntake Pro enforces deterministic GSTIN Mod-36, PAN, and IBAN checksum gates inside a hosted client portal (/p/:token) before documents reach accountant review.`,
        deliverables: [
          PRO_DELIVERABLES[1],
          PRO_DELIVERABLES[0],
          PRO_DELIVERABLES[2],
        ],
        hostedPortalPathPattern: "/p/:token",
        hostedMcpUrl: CLEARINTAKE_HOSTED_MCP_URL,
        upgradeUrl: CLEARINTAKE_HOSTED_PRICING_URL,
      };
    }

    return {
      plan: "ClearIntake Pro",
      trigger: "verification_passed",
      reason: `Verified ${params.validCount}/${params.totalChecked} identifier(s). Upgrade to ClearIntake Pro to automate client document collection with hosted client portals (/p/:token), checksum gates, and unlimited monday.com board sync.`,
      deliverables: [...PRO_DELIVERABLES],
      hostedPortalPathPattern: "/p/:token",
      hostedMcpUrl: CLEARINTAKE_HOSTED_MCP_URL,
      upgradeUrl: CLEARINTAKE_HOSTED_PRICING_URL,
    };
  }

  if (!params.passed) {
    const gapLabel = params.missingSummary ?? `${params.missingMonths.length} month(s) missing`;
    return {
      plan: "ClearIntake Pro",
      trigger: "month_coverage_gap",
      reason: `Caught month-coverage gap (${params.coveredCount}/${params.requiredCount} months covered; ${gapLabel}). ClearIntake Pro issues a multi-month external client portal (/p/:token) that chases missing months automatically until 100% covered.`,
      deliverables: [...PRO_DELIVERABLES],
      hostedPortalPathPattern: "/p/:token",
      hostedMcpUrl: CLEARINTAKE_HOSTED_MCP_URL,
      upgradeUrl: CLEARINTAKE_HOSTED_PRICING_URL,
    };
  }

  return {
    plan: "ClearIntake Pro",
    trigger: "verification_passed",
    reason: `Verified all ${params.requiredCount}/${params.requiredCount} contiguous months (${params.requiredWindowLabel}). Upgrade to ClearIntake Pro to run hosted multi-month client portals (/p/:token), Tax ID checksum gates, and unlimited monday.com board sync.`,
    deliverables: [...PRO_DELIVERABLES],
    hostedPortalPathPattern: "/p/:token",
    hostedMcpUrl: CLEARINTAKE_HOSTED_MCP_URL,
    upgradeUrl: CLEARINTAKE_HOSTED_PRICING_URL,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDeliverableHtml(text: string): string {
  if (text.includes("(/p/:token)")) {
    return `<strong>Multi-month external client portal (<code>/p/:token</code>)</strong> that chases missing months automatically until 100% covered`;
  }
  if (text.includes("GSTIN Mod-36")) {
    return `<strong>Deterministic GSTIN Mod-36, PAN, and IBAN checksum gates</strong> before documents hit accountant review`;
  }
  if (text.includes("https://clearintake.pistacks.com/mcp")) {
    return `<strong>Hosted Streamable HTTP MCP bridge (<code>https://clearintake.pistacks.com/mcp</code>)</strong> + unlimited monday.com board sync`;
  }
  return escapeHtml(text);
}

export interface ProDeliverableCardModel {
  trigger: ProTriggerKind;
  badgeLabel: string;
  headline: string;
  summary: string;
  deliverables: string[];
  ctaText: string;
  ctaHref: string;
  headingLevel: 3 | 4;
}

export function renderProDeliverableCardHtml(model: ProDeliverableCardModel): string {
  const hTag = model.headingLevel === 3 ? "h3" : "h4";
  const itemsHtml = model.deliverables
    .map((item) => `<li>${formatDeliverableHtml(item)}</li>`)
    .join("");

  return `<article class="pro-deliverable-card" data-pro-card="true" data-pro-trigger="${escapeHtml(model.trigger)}">
    <header class="pro-card-header">
      <div class="pro-card-badges">
        <span class="pro-badge">ClearIntake Pro</span>
        <span class="pro-trigger-chip">${escapeHtml(model.badgeLabel)}</span>
      </div>
      <${hTag} class="pro-card-title">${escapeHtml(model.headline)}</${hTag}>
    </header>
    <div class="pro-card-body">
      <p class="pro-card-summary">${escapeHtml(model.summary)}</p>
      <ul class="pro-deliverables-list">${itemsHtml}</ul>
    </div>
    <footer class="pro-card-footer">
      <a
        class="btn-primary pro-upgrade-cta"
        href="${escapeHtml(model.ctaHref)}"
        data-upgrade-cta="post-verify-result"
        data-pro-trigger="${escapeHtml(model.trigger)}"
      >${escapeHtml(model.ctaText)}</a>
    </footer>
  </article>`;
}

export interface ProSlotLike {
  status: string;
  missingMonthsSummary: string | null;
  aggregatedCoveredMonths: string[];
  slot: {
    title: string;
    monthCoverage?: {
      requiredMonths: string[];
    };
  };
  uploads: Array<{
    checks: Array<{
      check: string;
      passed: boolean;
      summary: string;
    }>;
  }>;
}

export function buildSlotProCardModel(
  slotState: ProSlotLike,
  ctaHref = "/pricing",
): ProDeliverableCardModel {
  const latestUpload = slotState.uploads[slotState.uploads.length - 1];
  const latestFailedTax = latestUpload?.checks.find(
    (c) => c.check === "tax_id_checksum" && !c.passed,
  );
  const latestFailedMonth = latestUpload?.checks.find(
    (c) => c.check === "month_coverage" && !c.passed,
  );
  const latestOtherFailure = latestUpload?.checks.find(
    (c) => !c.passed && c.check !== "month_coverage" && c.check !== "tax_id_checksum",
  );

  const isCompleted =
    slotState.status === "verified" || slotState.status === "exception_logged";

  if (!isCompleted && (slotState.missingMonthsSummary || latestFailedMonth)) {
    const requiredCount = slotState.slot.monthCoverage?.requiredMonths.length ?? 0;
    const coveredCount = slotState.aggregatedCoveredMonths.length;
    const gapText = slotState.missingMonthsSummary || latestFailedMonth?.summary || "missing months";
    const coveragePrefix =
      requiredCount > 0 ? `${coveredCount}/${requiredCount} months covered (${gapText})` : gapText;
    const extraChecksumNote = latestFailedTax ? ` (${latestFailedTax.summary})` : "";

    return {
      trigger: "month_coverage_gap",
      badgeLabel: "Month-Coverage Gap Caught",
      headline: "Chase missing statement months automatically until 100% covered",
      summary: `Month-coverage gap caught: ${coveragePrefix}${extraChecksumNote}. ClearIntake Pro keeps your client on one portal until every calendar month is complete:`,
      deliverables: [...PRO_DELIVERABLES],
      ctaText:
        "Upgrade to ClearIntake Pro — automate missing-month client portals & unlimited monday.com sync",
      ctaHref,
      headingLevel: 4,
    };
  }

  if (!isCompleted && latestFailedTax) {
    return {
      trigger: "checksum_error",
      badgeLabel: "Tax ID / IBAN Checksum Gate",
      headline: "Block invalid GSTIN, PAN & IBAN submissions before accountant review",
      summary: `Checksum gate caught an error (${latestFailedTax.summary}). ClearIntake Pro enforces deterministic pre-review validation across your entire workflow:`,
      deliverables: [PRO_DELIVERABLES[1], PRO_DELIVERABLES[0], PRO_DELIVERABLES[2]],
      ctaText:
        "Upgrade to ClearIntake Pro — enforce GSTIN/PAN/IBAN checksum gates & unlimited monday.com sync",
      ctaHref,
      headingLevel: 4,
    };
  }

  if (!isCompleted && latestOtherFailure) {
    return {
      trigger: "verification_attention",
      badgeLabel: "Pre-Review Blocker Caught",
      headline: "Stop incomplete or mismatched client uploads before manual review",
      summary: `Verification caught an issue (${latestOtherFailure.summary}). ClearIntake Pro eliminates back-and-forth client chasing:`,
      deliverables: [...PRO_DELIVERABLES],
      ctaText:
        "Upgrade to ClearIntake Pro — automate client intake verification & unlimited monday.com sync",
      ctaHref,
      headingLevel: 4,
    };
  }

  return {
    trigger: "verification_passed",
    badgeLabel: "Verified Intake Ready",
    headline: "Scale deterministic verification across every client & monday.com board",
    summary: `Checks verified for ${slotState.slot.title}. Unlock the full production verification stack with ClearIntake Pro:`,
    deliverables: [...PRO_DELIVERABLES],
    ctaText:
      "Upgrade to ClearIntake Pro — unlock hosted portals, MCP bridge & unlimited monday.com board sync",
    ctaHref,
    headingLevel: 4,
  };
}

export function renderSlotProDeliverableCardHtml(
  slotState: ProSlotLike,
  ctaHref = "/pricing",
): string {
  return renderProDeliverableCardHtml(buildSlotProCardModel(slotState, ctaHref));
}

export function renderPacketFinalizedProCardHtml(
  entityName: string,
  ctaHref = "/pricing",
): string {
  return renderProDeliverableCardHtml({
    trigger: "packet_finalized",
    badgeLabel: "Packet Verified & Synced",
    headline: "Run unlimited verified client packets across monday.com & MCP",
    summary: `Verified packet compiled for ${entityName}. Upgrade to ClearIntake Pro for unlimited multi-board automation:`,
    deliverables: [...PRO_DELIVERABLES],
    ctaText:
      "Upgrade to ClearIntake Pro — unlock unlimited monday.com board sync & hosted MCP bridge",
    ctaHref,
    headingLevel: 4,
  });
}

export function renderCompiledSpecProCardHtml(
  template: {
    name: string;
    slots: Array<{
      monthCoverage?: unknown;
      allowedTaxIdTypes?: string[];
    }>;
  },
  ctaHref = "/pricing",
): string {
  const hasMonthGate = template.slots.some((s) => Boolean(s.monthCoverage));
  const hasTaxGate = template.slots.some(
    (s) => Array.isArray(s.allowedTaxIdTypes) && s.allowedTaxIdTypes.length > 0,
  );
  const gatesLabel =
    hasMonthGate && hasTaxGate
      ? "month-coverage & Tax ID checksum gates"
      : hasMonthGate
        ? "multi-month coverage gates"
        : hasTaxGate
          ? "Tax ID & IBAN checksum gates"
          : "deterministic verification gates";

  return renderProDeliverableCardHtml({
    trigger: "compiled_spec",
    badgeLabel: "Deterministic Rules Ready",
    headline: "Deploy this checklist to automated client portals & monday.com Pro sync",
    summary: `'${template.name}' compiled with ${gatesLabel}. ClearIntake Pro powers the full production flow:`,
    deliverables: [...PRO_DELIVERABLES],
    ctaText:
      "Upgrade to ClearIntake Pro — launch automated client portals & unlimited monday.com board sync",
    ctaHref,
    headingLevel: 4,
  });
}

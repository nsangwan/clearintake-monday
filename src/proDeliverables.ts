import { feedback } from "./ui/feedback";

export const INTENT_API_PATH = "/api/v1/intent";
export const OPS_BEACON_URL = "https://ops.pistacks.com/v1/beacon";
export const CLEARINTAKE_HOSTED_MCP_URL = "https://clearintake.pistacks.com/mcp";
export const CLEARINTAKE_HOSTED_PRICING_URL = "https://clearintake.pistacks.com/pricing";

export const PRO_DELIVERABLES = [
  "Multi-month external client portal (/p/:token) that chases missing months automatically until 100% covered",
  "Automated GSTIN Mod-36, PAN, and IBAN checksum gates before documents hit accountant review",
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

export interface UpgradeClickIntentPayload {
  action: "upgrade_click";
  source: string;
  tier: "pro" | "business" | "team" | "enterprise";
  currency?: "USD" | "EUR" | "GBP" | "CAD";
}

export function buildUpgradeClickPayload(
  source = "post-verify-result",
  tier: "pro" | "business" | "team" | "enterprise" = "pro",
  currency?: "USD" | "EUR" | "GBP" | "CAD",
): UpgradeClickIntentPayload {
  const safeSource = /^[a-zA-Z0-9._:/-]{1,64}$/.test(source) ? source : "post-verify-result";
  return currency
    ? { action: "upgrade_click", source: safeSource, tier, currency }
    : { action: "upgrade_click", source: safeSource, tier };
}

/**
 * Emits upgrade_click telemetry solely through POST /api/v1/intent (with keepalive)
 * so upgrade CTA clicks are never double-counted by both client beacon and server ingest.
 */
export function emitUpgradeClickBeacon(
  source = "post-verify-result",
  tier: "pro" | "business" | "team" | "enterprise" = "pro",
  currency?: "USD" | "EUR" | "GBP" | "CAD",
): void {
  const payload = buildUpgradeClickPayload(source, tier, currency);
  const body = JSON.stringify(payload);

  try {
    if (typeof fetch === "function") {
      const init = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      } as RequestInit;
      void fetch(INTENT_API_PATH, init).catch(() => undefined);
    }
  } catch {
    // Non-fatal telemetry failure
  }
}

export interface UpgradeCtaElementLike {
  dataset?: Record<string, string | undefined>;
  getAttribute?(name: string): string | null;
}

export interface UpgradeCtaEventLike {
  target?: { closest?: (selector: string) => UpgradeCtaElementLike | null } | null;
  button?: number;
  stopPropagation?: () => void;
}

export interface UpgradeCtaEventRoot {
  addEventListener(type: "click" | "auxclick", listener: (event: UpgradeCtaEventLike) => void): void;
}

function parseIntentTier(raw?: string): "pro" | "business" | "team" | "enterprise" {
  if (raw === "business" || raw === "team" || raw === "enterprise") return raw;
  return "pro";
}

/**
 * Binds upgrade CTA click/middle-click tracking to a root node (document.body in browser).
 * Only calls stopPropagation() on Polar checkout links so beacon.js on document does not
 * double-count, while never suppressing Wise modal or other button click handlers.
 */
export function bindUpgradeCtaTracking(root: UpgradeCtaEventRoot): void {
  const handleCtaActivation = (event: UpgradeCtaEventLike) => {
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    const cta = target.closest("[data-upgrade-cta]");
    if (!cta) return;
    const href = typeof cta.getAttribute === "function" ? (cta.getAttribute("href") || "") : "";
    if (href.includes("buy.polar.sh") || href.includes("sandbox.polar.sh") || href.includes("/checkout/")) {
      event.stopPropagation?.();
    }
    const source = cta.dataset?.upgradeCta || "post-verify-result";
    const tier = parseIntentTier(cta.dataset?.intentTier);
    emitUpgradeClickBeacon(source, tier);
  };

  root.addEventListener("click", (event) => {
    handleCtaActivation(event);
  });

  root.addEventListener("auxclick", (event) => {
    if (event.button === 1) {
      handleCtaActivation(event);
    }
  });
}

export interface McpProUpgradePayload {
  plan: "ClearIntake Pro";
  trigger: "month_coverage_gap" | "checksum_error" | "verification_passed";
  reason: string;
  deliverables: string[];
  hostedPortalPathPattern: "/p/:token";
  hostedMcpUrl: string;
  upgradeUrl: string;
  checkoutUrl?: string;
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
        checkoutUrl?: string | null;
      }
    | {
        tool: "verify_statement_month_coverage";
        passed: boolean;
        requiredCount: number;
        coveredCount: number;
        requiredWindowLabel: string;
        missingMonths: string[];
        missingSummary: string | null;
        checkoutUrl?: string | null;
      },
): McpProUpgradePayload {
  const checkoutField = params.checkoutUrl ? { checkoutUrl: params.checkoutUrl } : {};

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
        reason: `Caught ${params.invalidCount || 1} ${failedTypes} check failure(s) (${firstReason}). ClearIntake Pro enforces automated GSTIN Mod-36, PAN, and IBAN checksum gates inside a hosted client portal (/p/:token) before documents reach accountant review.`,
        deliverables: [
          PRO_DELIVERABLES[1],
          PRO_DELIVERABLES[0],
          PRO_DELIVERABLES[2],
        ],
        hostedPortalPathPattern: "/p/:token",
        hostedMcpUrl: CLEARINTAKE_HOSTED_MCP_URL,
        upgradeUrl: CLEARINTAKE_HOSTED_PRICING_URL,
        ...checkoutField,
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
      ...checkoutField,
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
      ...checkoutField,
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
    ...checkoutField,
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
    return `<strong>Automated GSTIN Mod-36, PAN, and IBAN checksum gates</strong> before documents hit accountant review`;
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
  externalCheckout?: boolean;
  includeWiseOption?: boolean;
}

export function renderProDeliverableCardHtml(model: ProDeliverableCardModel): string {
  const hTag = model.headingLevel === 3 ? "h3" : "h4";
  const itemsHtml = model.deliverables
    .map((item) => `<li>${formatDeliverableHtml(item)}</li>`)
    .join("");
  const targetAttrs = model.externalCheckout ? ' target="_blank" rel="noopener noreferrer"' : "";
  const wiseBtnHtml = model.includeWiseOption
    ? `<button
        type="button"
        class="btn-secondary pro-wise-cta"
        data-open-wise-modal="true"
        data-upgrade-cta="post-run-wise"
        data-intent-tier="pro"
      >Request Wise B2B Invoice (USD / EUR / GBP / CAD)</button>`
    : "";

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
        href="${escapeHtml(model.ctaHref)}"${targetAttrs}
        data-upgrade-cta="post-verify-result"
        data-intent-tier="pro"
        data-pro-trigger="${escapeHtml(model.trigger)}"
      >${escapeHtml(model.ctaText)}</a>
      ${feedback}
      ${wiseBtnHtml}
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
  ctaHref = "/checkout/pro",
  options?: { externalCheckout?: boolean },
): ProDeliverableCardModel {
  const priceSuffix = ctaHref === "/monday-pricing" ? "" : " ($49/mo)";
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
      ctaText: `Upgrade to ClearIntake Pro${priceSuffix} — automate missing-month client portals`,
      ctaHref,
      headingLevel: 4,
      externalCheckout: options?.externalCheckout,
    };
  }

  if (!isCompleted && latestFailedTax) {
    return {
      trigger: "checksum_error",
      badgeLabel: "Tax ID / IBAN Checksum Gate",
      headline: "Block invalid GSTIN, PAN & IBAN submissions before accountant review",
      summary: `Checksum gate caught an error (${latestFailedTax.summary}). ClearIntake Pro enforces automated pre-review validation across your entire workflow:`,
      deliverables: [PRO_DELIVERABLES[1], PRO_DELIVERABLES[0], PRO_DELIVERABLES[2]],
      ctaText: `Upgrade to ClearIntake Pro${priceSuffix} — enforce GSTIN/PAN/IBAN checksum gates`,
      ctaHref,
      headingLevel: 4,
      externalCheckout: options?.externalCheckout,
    };
  }

  if (!isCompleted && latestOtherFailure) {
    return {
      trigger: "verification_attention",
      badgeLabel: "Pre-Review Blocker Caught",
      headline: "Stop incomplete or mismatched client uploads before manual review",
      summary: `Verification caught an issue (${latestOtherFailure.summary}). ClearIntake Pro eliminates back-and-forth client chasing:`,
      deliverables: [...PRO_DELIVERABLES],
      ctaText: `Upgrade to ClearIntake Pro${priceSuffix} — automate client intake verification`,
      ctaHref,
      headingLevel: 4,
      externalCheckout: options?.externalCheckout,
    };
  }

  return {
    trigger: "verification_passed",
    badgeLabel: "Verified Intake Ready",
    headline: "Scale automated verification across every client & monday.com board",
    summary: `Checks verified for ${slotState.slot.title}. Unlock the full production verification stack with ClearIntake Pro:`,
    deliverables: [...PRO_DELIVERABLES],
    ctaText: `Upgrade to ClearIntake Pro${priceSuffix} — unlock hosted portals & unlimited sync`,
    ctaHref,
    headingLevel: 4,
    externalCheckout: options?.externalCheckout,
  };
}

export function renderSlotProDeliverableCardHtml(
  slotState: ProSlotLike,
  ctaHref = "/checkout/pro",
  options?: { externalCheckout?: boolean },
): string {
  return renderProDeliverableCardHtml(buildSlotProCardModel(slotState, ctaHref, options));
}

export function renderPacketFinalizedProCardHtml(
  entityName: string,
  ctaHref = "/checkout/pro",
  options?: { externalCheckout?: boolean },
): string {
  const priceSuffix = ctaHref === "/monday-pricing" ? "" : " ($49/mo)";
  return renderProDeliverableCardHtml({
    trigger: "packet_finalized",
    badgeLabel: "Packet Verified & Synced",
    headline: "Run unlimited verified client packets across monday.com & MCP",
    summary: `Verified packet compiled for ${entityName}. Upgrade to ClearIntake Pro for unlimited multi-board automation:`,
    deliverables: [...PRO_DELIVERABLES],
    ctaText: `Upgrade to ClearIntake Pro${priceSuffix} — unlock unlimited board sync & MCP bridge`,
    ctaHref,
    headingLevel: 4,
    externalCheckout: options?.externalCheckout,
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
  options?: { externalCheckout?: boolean; includeWiseOption?: boolean },
): string {
  const priceSuffix = ctaHref === "/monday-pricing" ? "" : " ($49/mo)";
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
          : "automated verification gates";

  return renderProDeliverableCardHtml({
    trigger: "compiled_spec",
    badgeLabel: "Checklist Rules Ready",
    headline: "Deploy this checklist to automated client portals & monday.com Pro sync",
    summary: `'${template.name}' compiled with ${gatesLabel}. ClearIntake Pro powers the full production flow:`,
    deliverables: [...PRO_DELIVERABLES],
    ctaText: `Upgrade to ClearIntake Pro${priceSuffix} — launch automated client portals`,
    ctaHref,
    headingLevel: 4,
    externalCheckout: options?.externalCheckout,
    includeWiseOption: options?.includeWiseOption,
  });
}

import { feedback, feedbackScript } from "./feedback";
import { buildPortalSamplePayloads, DEMO_TEMPLATES } from "../templates";
import {
  renderPacketFinalizedProCardHtml,
  renderSlotProDeliverableCardHtml,
} from "../proDeliverables";
import type { PortalSnapshot } from "../types";
import {
  CLEARINTAKE_BASE_URL,
  renderDemoVideoBodyHtml,
  renderDualPricingBodyHtml,
  renderMondayPricingBodyHtml,
  SUPPORT_EMAIL,
} from "./marketplace";

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderShell(params: {
  title: string;
  currentPath: string;
  bodyHtml: string;
  scriptUrl?: string;
  inlineScript?: string;
}): string {
  const navItems = [
    { href: "/", label: "Intake Studio" },
    { href: "/monday-pricing", label: "monday Pricing" },
    { href: "/demo-video", label: "3-Step Demo" },
    { href: "/how-to-use", label: "Setup Guide" },
    { href: "/privacy", label: "Privacy" },
    { href: "/terms", label: "Terms" },
    { href: "/support", label: "Support" },
  ];

  const navHtml = navItems
    .map(
      (item) =>
        `<li><a href="${item.href}"${params.currentPath === item.href ? ' aria-current="page"' : ""}>${escapeHtml(item.label)}</a></li>`,
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(params.title)}</title>
  <meta name="description" content="Catch missing bank statement months, invalid PAN/GSTIN/EIN/VAT/IBAN checksums, and wrong-entity uploads via a zero-login client link synced to monday.com.">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  ${params.currentPath.startsWith("/p/") ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${CLEARINTAKE_BASE_URL}${escapeHtml(params.currentPath)}">`}
  <link rel="stylesheet" href="/assets/styles.css">
</head>
<body>
  <header class="top-header">
    <div class="top-header-inner">
      <a class="brand-link" href="/" aria-label="ClearIntake Intake Studio">
        <span class="brand-mark" aria-hidden="true">CI</span>
        <span class="brand-text">
          <strong>ClearIntake</strong>
          <small>Client packet verification for monday.com &amp; web</small>
        </span>
      </a>
      <nav aria-label="ClearIntake primary navigation">
        <ul class="nav-links">${navHtml}</ul>
      </nav>
    </div>
  </header>
  <main class="page-shell">
    ${params.bodyHtml}
    <footer class="hint" style="margin-block-start:1.75rem;">Anonymous run counts and check summaries are retained for 30 days for troubleshooting.${!params.currentPath.startsWith("/monday") && params.currentPath !== "/board-view" ? ' · <a href="https://hub.pistacks.com">by PiStack</a>' : ""}</footer>
  </main>
  <script>${feedbackScript}</script>
  ${params.scriptUrl ? `<script src="${params.scriptUrl}" defer></script>` : ""}
  ${params.inlineScript ? `<script>${params.inlineScript}</script>` : ""}
</body>
</html>`;
}

export function renderStudioPage(
  currentPath: "/" | "/board-view" | "/monday-view",
  options?: { polarCheckoutUrl?: string | null; checkoutSuccess?: boolean },
): string {
  const isBoardView = currentPath !== "/";
  const polarCheckoutUrl = isBoardView ? null : (options?.polarCheckoutUrl ?? null);
  const checkoutSuccess = !isBoardView && options?.checkoutSuccess === true;
  const defaultDemo = DEMO_TEMPLATES[0]!;

  const checkoutBannerHtml = checkoutSuccess
    ? `<div id="checkout-success-banner" class="checkout-success-banner" role="status" aria-live="polite">
        <div class="checkout-success-body">
          <strong>ClearIntake Pro checkout confirmed.</strong>
          <p>Copy the <code>CINT-</code> key from your email, set your firm workspace slug in Step 1, and open <strong>Activate Polar License Key</strong> below.</p>
        </div>
        <button type="button" id="dismiss-checkout-banner" class="btn-secondary checkout-dismiss-btn" aria-label="Dismiss checkout confirmation">Dismiss</button>
      </div>`
    : "";

  const standaloneUpgradeHtml = isBoardView
    ? ""
    : `<details class="panel-card" style="margin-block-top:1rem;"><summary style="cursor:pointer;font-weight:600;font-size:0.9rem;">Firm Pro ($49/mo), Wise B2B invoicing &amp; license key activation</summary><section id="standalone-upgrade-bar" class="upgrade-bar" style="margin-block-start:0.85rem;" aria-labelledby="standalone-upgrade-heading">
        <div>
          <h2 id="standalone-upgrade-heading">Standalone Firm Pro ($49/mo) &amp; Multi-Currency Invoicing</h2>
          <p class="hint" style="margin:0;">Unlimited client portals, missing-month gates, and JSON packet webhooks. Pay by card or request a Wise B2B invoice in USD, EUR, GBP, or CAD.</p>
        </div>
        <div class="upgrade-bar-actions">
          <a
            id="standalone-polar-checkout-cta"
            class="btn-primary"
            href="${polarCheckoutUrl ? escapeHtml(polarCheckoutUrl) : "/pricing"}"${polarCheckoutUrl ? ' target="_blank" rel="noopener noreferrer"' : " hidden"}
            data-upgrade-cta="studio-upgrade-bar"
            data-intent-tier="pro"
          >Upgrade to Firm Pro ($49/mo via Polar)</a>
          ${polarCheckoutUrl ? feedback : ""}
          <button
            type="button"
            id="open-wise-invoice-btn"
            class="btn-secondary"
            data-open-wise-modal="true"
            data-upgrade-cta="wise-invoice-cta"
            data-intent-tier="pro"
          >Request Wise B2B Invoice (USD / EUR / GBP / CAD)</button>
          ${polarCheckoutUrl ? "" : feedback}
        </div>
      </section></details>`;

  const wiseDialogHtml = isBoardView
    ? ""
    : `<dialog id="wise-invoice-dialog" closedby="any" aria-labelledby="wise-dialog-title">
        <h1 id="wise-dialog-title" style="font-size:1.2rem; margin-block-start:0;">Request a Wise B2B Invoice</h1>
        <p class="hint">We issue multi-currency Wise bank transfer invoices (USD, EUR, GBP, or CAD) within 1 business day.</p>
        <form id="wise-invoice-form" action="/api/v1/lead" method="POST" novalidate>
          <div class="visually-hidden" aria-hidden="true">
            <label for="wise-website">Website</label>
            <input type="text" id="wise-website" name="website" tabindex="-1" autocomplete="off">
          </div>
          <div class="field">
            <label for="wise-email">Work email <span aria-hidden="true">*</span></label>
            <input type="email" id="wise-email" name="email" required maxlength="254" autocomplete="email" autofocus placeholder="finance@yourfirm.com">
          </div>
          <div class="field">
            <label for="wise-company">Firm legal name <span aria-hidden="true">*</span></label>
            <input type="text" id="wise-company" name="company" required maxlength="120" autocomplete="organization" placeholder="Acme Advisory LLP">
          </div>
          <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 0.75rem;">
            <div class="field">
              <label for="wise-plan">Plan tier</label>
              <select id="wise-plan" name="plan">
                <option value="pro">Firm Pro ($49/mo)</option>
                <option value="team">Team</option>
                <option value="business">Business</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
            <div class="field">
              <label for="wise-currency">Currency</label>
              <select id="wise-currency" name="currency">
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="CAD">CAD ($)</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="wise-notes">PO number or billing notes (optional)</label>
            <textarea id="wise-notes" name="notes" maxlength="1000" placeholder="PO #2026-114, annual billing for 10 coordinators."></textarea>
          </div>
          <div id="wise-form-feedback" aria-live="polite"></div>
          <div style="display:flex; flex-wrap:wrap; gap:0.65rem; margin-block-start:0.75rem;">
            <button type="submit" id="wise-submit-btn">Send Wise invoice request</button>
          </div>
        </form>
        <button type="button" id="close-wise-dialog-btn" style="margin-top:14px">Cancel</button>
      </dialog>`;

  const presetChipsHtml = DEMO_TEMPLATES.map(
    (tpl) => `<button
      type="button"
      class="preset-chip"
      data-demo-template-id="${escapeHtml(tpl.templateId)}"
      data-demo-name="${escapeHtml(tpl.name)}"
      data-demo-prompt="${escapeHtml(tpl.sourcePrompt)}"
    >${escapeHtml(tpl.name)} (${tpl.slots.length} slots)</button>`,
  ).join("");

  const bodyHtml = `
    <div id="studio-app" data-board-view="${isBoardView ? "true" : "false"}">
    ${checkoutBannerHtml}
    <div class="context-strip" role="status">
      <span id="monday-sdk-status">${
        isBoardView
          ? "Connecting monday.com Board View SDK to bind active board columns and item..."
          : "Standalone Studio — also works directly inside monday.com boards"
      }</span>
      <div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">
        <span id="token-budget-summary">Ready to verify client packets</span>
        <button type="button" id="open-studio-advisor-btn" class="btn-secondary ci-chat-mini-btn">Ask Intake Assistant</button>
      </div>
    </div>

    <section class="hero-studio" style="grid-template-columns:minmax(0,1fr);" aria-labelledby="hero-heading">
      <div class="hero-copy">
        <div>
          <span class="eyebrow-pill">Zero-Login Client Document Check</span>
          <h1 id="hero-heading">Catch missing statement months and bad Tax IDs before client files reach your team</h1>
          <p>Paste your document request list or pick a template below to issue a zero-login client upload link that checks contiguous bank months and PAN, GSTIN, EIN, VAT, or IBAN check digits automatically.</p>
        </div>
        <div class="preset-pill-bar">
          <span class="preset-bar-label">Start with a ready-made onboarding checklist</span>
          <div class="preset-buttons">
            <button
              type="button"
              class="btn-primary preset-sample-cta"
              data-demo-template-id="${escapeHtml(defaultDemo.templateId)}"
              data-demo-name="${escapeHtml(defaultDemo.name)}"
              data-demo-prompt="${escapeHtml(defaultDemo.sourcePrompt)}"
            >Try sample checklist</button>
            ${presetChipsHtml}
          </div>
        </div>
        <details style="margin-block-start:0.55rem;">
          <summary style="cursor:pointer;font-weight:600;font-size:0.85rem;">See example caught missing bank months &amp; mistyped GSTIN</summary>
          <aside class="intake-specimen" style="margin-block-start:0.6rem;" aria-label="Caught client packet defect specimen">
            <div class="specimen-topbar">
              <span class="specimen-entity">Acme Logistics Pvt Ltd · Priya Nair</span>
              <span class="specimen-board-tag">3 Required Slots</span>
            </div>
            <div class="specimen-body">
              <div class="specimen-slot">
                <div class="specimen-slot-head">
                  <span class="specimen-slot-title">1. Bank Statements (Apr–Sep 2026)</span>
                  <span class="specimen-flag">HOLD · 3/6 MONTHS</span>
                </div>
                <p class="specimen-detail">Uploaded Apr–Jun statement — <strong>Jul–Sep 2026 missing</strong>. Client prompted for remaining months immediately.</p>
              </div>
              <div class="specimen-slot is-danger">
                <div class="specimen-slot-head">
                  <span class="specimen-slot-title">2. Corporate PAN / GSTIN Certificate</span>
                  <span class="specimen-flag is-red">CHECK DIGIT CAUGHT</span>
                </div>
                <p class="specimen-detail">Caught mistyped <code>27AABCS1234K1Z0</code>; verified replacement <code>AABCA4829K</code> matched <strong>Acme Logistics Pvt Ltd</strong>.</p>
              </div>
            </div>
          </aside>
        </details>
      </div>
    </section>

    <div class="studio-grid">
      <section class="panel-card" aria-labelledby="step1-heading">
        ${isBoardView ? "" : `<details id="license-panel" hidden>
          <summary>Activate Polar License Key</summary>
          <form id="license-form" method="post">
            <div class="field">
              <label for="license-key">ClearIntake Pro license key</label>
              <span class="hint" id="license-hint">Set your firm workspace slug below before activating.</span>
              <input id="license-key" type="password" placeholder="CINT-..." autocomplete="off" required maxlength="255" aria-describedby="license-hint">
            </div>
            <button type="submit" class="btn-primary">Activate Pro</button>
            <p role="status" id="license-status"></p>
          </form>
        </details>`}
        <form id="compile-form" action="/api/v1/compile-template" method="POST" aria-labelledby="step1-heading" novalidate>
          <fieldset>
            <legend id="step1-heading">Step 1 · Define Document Checklist</legend>

            <details style="margin-block-end:0.75rem;"><summary style="cursor:pointer;font-weight:600;font-size:0.86rem;">Firm workspace slug (optional)</summary>
            <div class="field" style="margin-block-start:0.65rem;">
              <label for="workspace-id">Workspace slug <span aria-hidden="true">*</span></label>
              <span id="ws-hint" class="hint">Auto-filled from your monday.com account when embedded.</span>
              <input
                type="text"
                id="workspace-id"
                name="workspaceId"
                value="ws-clearintake-demo"
                required
                pattern="[\\-A-Za-z0-9._:]{3,80}"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                aria-describedby="ws-hint"
                data-error="ws-error"
              >
              <div id="ws-error" class="error-msg" hidden>Enter a workspace slug (3–80 letters, numbers, or hyphens).</div>
            </div>
            </details>

            <div class="field">
              <label for="template-name">Packet title shown to client <span aria-hidden="true">*</span></label>
              <input
                type="text"
                id="template-name"
                name="name"
                value="${escapeHtml(defaultDemo.name)}"
                required
                minlength="4"
                maxlength="120"
                data-error="tpl-name-error"
              >
              <div id="tpl-name-error" class="error-msg" hidden>Enter a checklist title of at least 4 characters.</div>
            </div>

            <div class="field">
              <label for="checklist-prompt">Paste your onboarding email or describe required documents <span aria-hidden="true">*</span></label>
              <span id="prompt-hint" class="hint">Paste bullets from an email or spreadsheet, or write in plain English (statement months, PAN/GSTIN/EIN/VAT/IBAN, signatures).</span>
              <textarea
                id="checklist-prompt"
                name="prompt"
                required
                minlength="20"
                aria-describedby="prompt-hint"
                data-error="prompt-error"
              >${escapeHtml(defaultDemo.sourcePrompt)}</textarea>
              <div id="prompt-error" class="error-msg" hidden>Describe the required documents in at least 20 characters.</div>
            </div>

            <div style="display:flex; flex-wrap:wrap; gap:0.65rem;">
              <button type="submit">Save checklist rules</button>
              <button type="button" id="inspect-spec-btn">Inspect rule JSON</button>
            </div>
            <p id="compile-status" role="status" class="hint" style="margin-block-start:0.65rem;"></p>
          </fieldset>
        </form>
        <div id="compiled-spec-preview" aria-live="polite"></div>
      </section>

      <section class="panel-card" aria-labelledby="step2-heading">
        <form id="create-portal-form" action="/api/v1/portals" method="POST" aria-labelledby="step2-heading" novalidate>
          <fieldset>
            <legend id="step2-heading">Step 2 · Issue Zero-Login Client Upload Link</legend>

            <div class="field">
              <label for="portal-template-id">Active checklist <span aria-hidden="true">*</span></label>
              <select id="portal-template-id" name="templateId" required>
                <option value="${escapeHtml(defaultDemo.templateId)}">${escapeHtml(defaultDemo.name)}</option>
              </select>
            </div>

            <div class="field">
              <label for="client-entity-name">Expected client legal entity name <span aria-hidden="true">*</span></label>
              <span id="entity-hint" class="hint">Flags personal or wrong-subsidiary statements before handoff.</span>
              <input
                type="text"
                id="client-entity-name"
                name="clientEntityName"
                value="Acme Logistics Pvt Ltd"
                required
                minlength="2"
                aria-describedby="entity-hint"
                data-error="entity-error"
              >
              <div id="entity-error" class="error-msg" hidden>Enter the client legal entity name (at least 2 characters).</div>
            </div>

            <div class="field">
              <label for="client-contact-name">Client contact name <span aria-hidden="true">*</span></label>
              <input
                type="text"
                id="client-contact-name"
                name="clientName"
                value="Priya Nair"
                autocomplete="name"
                required
                minlength="2"
                data-error="contact-error"
              >
              <div id="contact-error" class="error-msg" hidden>Enter the client contact name.</div>
            </div>

            <details style="margin-block-end:0.75rem;"><summary style="cursor:pointer;font-weight:600;font-size:0.86rem;">Optional: Contact email &amp; monday.com board/item IDs</summary>
            <div class="field" style="margin-block-start:0.65rem;">
              <label for="client-contact-email">Client contact email</label>
              <input
                type="email"
                id="client-contact-email"
                name="clientEmail"
                value=""
                placeholder="finance@clientcompany.com"
                autocomplete="email"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                data-error="email-error"
              >
              <div id="email-error" class="error-msg" hidden>Enter a valid email address or leave empty.</div>
            </div>

            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 0.75rem;">
              <div class="field">
                <label for="monday-board-id">monday.com Board ID (optional)</label>
                <input type="text" id="monday-board-id" name="mondayBoardId" value="" placeholder="e.g. 78420190" autocorrect="off" spellcheck="false">
              </div>
              <div class="field">
                <label for="monday-item-id">monday.com Item ID (optional)</label>
                <input type="text" id="monday-item-id" name="mondayItemId" value="" placeholder="e.g. 99201455" autocorrect="off" spellcheck="false">
              </div>
            </div>
            </details>

            <button type="submit">Create signed client upload link</button>
            <div id="portal-created-banner" role="status" aria-live="polite"></div>
          </fieldset>
        </form>
      </section>
    </div>

    <details class="panel-card" id="portals-list-disclosure" style="margin-block-top:1rem;">
      <summary style="cursor:pointer;font-weight:600;font-size:0.9rem;">Issued client upload links in this workspace</summary>
      <section aria-labelledby="portals-table-caption" style="margin-block-start:0.85rem;">
        <div tabindex="0" role="region" aria-labelledby="portals-table-caption" class="table-wrapper">
          <table>
            <caption id="portals-table-caption">Client Verification Portals in This Workspace</caption>
            <thead>
              <tr>
                <th scope="col">Client Entity &amp; Contact</th>
                <th scope="col">Checklist</th>
                <th scope="col">monday.com Board / Item</th>
                <th scope="col">Slot Progress</th>
                <th scope="col">Portal Link</th>
              </tr>
            </thead>
            <tbody id="portals-tbody">
              <tr>
                <td colspan="5">Loading workspace portals...</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </details>

    ${standaloneUpgradeHtml}

    <dialog id="spec-dialog" closedby="any" aria-labelledby="spec-dialog-title">
      <h1 id="spec-dialog-title" style="font-size:1.2rem; margin-block-start:0;">Checklist Rule JSON</h1>
      <p class="hint">Structured slot checks for statement months, Tax ID checksums, and monday.com columns.</p>
      <div id="spec-dialog-body"></div>
      <form method="dialog" style="margin-block-start:1rem;">
        <button type="submit" autofocus>Close</button>
      </form>
    </dialog>
    <dialog id="studio-advisor-dialog" closedby="any" aria-labelledby="studio-advisor-title" class="ci-advisor-dialog">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;margin-block-end:0.65rem;">
        <h2 id="studio-advisor-title" style="margin:0;font-size:1.1rem;">ClearIntake Verification Assistant</h2>
        <button type="button" id="close-studio-advisor-btn" class="btn-secondary ci-chat-mini-btn">Close</button>
      </div>
      <div id="studio-advisor-root"></div>
    </dialog>
    ${wiseDialogHtml}
    </div>
  `;

  return renderShell({
    title: "ClearIntake — Client Document & Tax ID Verification for monday.com",
    currentPath,
    bodyHtml,
    scriptUrl: "/assets/studio.js",
  });
}

function formatShortMonth(ym: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!match) return ym;
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthIdx = Number(match[2]) - 1;
  return monthIdx >= 0 && monthIdx < 12 ? `${names[monthIdx]} ${match[1]}` : ym;
}

function formatMonthSpan(months: string[]): string {
  if (months.length === 0) return "";
  const first = formatShortMonth(months[0]);
  if (months.length === 1) return first;
  const last = formatShortMonth(months[months.length - 1]);
  const firstParts = first.split(" ");
  const lastParts = last.split(" ");
  if (firstParts.length === 2 && lastParts.length === 2 && firstParts[1] === lastParts[1]) {
    return `${firstParts[0]}–${lastParts[0]} ${lastParts[1]}`;
  }
  return `${first}–${last}`;
}

export function renderClientPortalPage(
  portal: PortalSnapshot,
  options?: { polarCheckoutUrl?: string | null; isReviewer?: boolean },
): string {
  const polarCheckoutUrl = options?.polarCheckoutUrl || null;
  const proCtaHref = polarCheckoutUrl ?? "/checkout/pro";
  const proCheckoutExternal = Boolean(polarCheckoutUrl);
  const isReviewer = options?.isReviewer === true;
  const isDemoSandbox = portal.workspaceId === "ws-clearintake-demo";
  const samplesBySlot = isDemoSandbox ? buildPortalSamplePayloads(portal.clientEntityName) : {};

  const slotsHtml = portal.slots
    .map((s) => {
      const pills: string[] = [];
      let requiredMonthsNoticeHtml = "";
      if (s.slot.monthCoverage) {
        const reqMonths = s.slot.monthCoverage.requiredMonths;
        const spanLabel = formatMonthSpan(
          reqMonths.length > 0
            ? reqMonths
            : [s.slot.monthCoverage.expectedStartMonth, s.slot.monthCoverage.expectedEndMonth],
        );
        pills.push(
          `<span class="rule-pill">Required months: ${escapeHtml(spanLabel)} (${reqMonths.length} months)</span>`,
        );
        const remainingList = s.missingMonths.length > 0 ? s.missingMonths : reqMonths;
        const remainingText = remainingList.map(formatShortMonth).join(", ");
        requiredMonthsNoticeHtml = `<div class="gap-callout" role="note" style="margin-block:0.5rem 0.75rem;">
          <strong>Before you upload — required statement months (${escapeHtml(spanLabel)}):</strong>
          Upload PDF, CSV, or text statements covering all <strong>${reqMonths.length} contiguous months</strong>: ${escapeHtml(remainingText)}.${s.aggregatedCoveredMonths.length > 0 ? ` Already verified: ${escapeHtml(s.aggregatedCoveredMonths.map(formatShortMonth).join(", "))}.` : ""}
        </div>`;
      }
      if (s.slot.allowedTaxIdTypes && s.slot.allowedTaxIdTypes.length > 0) {
        pills.push(
          `<span class="rule-pill">Requires valid: ${escapeHtml(s.slot.allowedTaxIdTypes.join(" / "))}</span>`,
        );
      }
      if (s.slot.requireEntityNameMatch) {
        pills.push(
          `<span class="rule-pill">Entity match: ${escapeHtml(portal.clientEntityName)}</span>`,
        );
      }
      if (s.slot.requireSignature) {
        pills.push(`<span class="rule-pill">Execution signature required</span>`);
      }
      if (s.slot.requireUnexpired || s.slot.documentKind === "insurance_certificate") {
        pills.push(`<span class="rule-pill">Active unexpired policy required</span>`);
      }
      if (s.slot.minPages > 1) {
        pills.push(`<span class="rule-pill">Minimum ${s.slot.minPages} pages</span>`);
      }

      const statusLabel =
        s.status === "verified"
          ? "Verified — ready for packet"
          : s.status === "exception_logged"
            ? "Reviewer waiver approved"
            : s.status === "exception_pending_review"
              ? "Exception pending reviewer approval"
              : s.status === "needs_attention"
                ? s.missingMonthsSummary
                  ? `Needs attention: ${s.missingMonthsSummary}`
                  : "Needs attention — inspect failed checks below"
                : "Pending your document upload";

      const slotSamples = samplesBySlot[s.slot.slotId] ?? [];
      const sampleButtonsHtml =
        slotSamples.length > 0
          ? `<div class="sample-bar">
              ${slotSamples
                .map(
                  (samp) => `<button
                    type="button"
                    data-sample-slot="${escapeHtml(s.slot.slotId)}"
                    data-sample-filename="${escapeHtml(samp.filename)}"
                    data-sample-content="${escapeHtml(samp.content)}"
                  >Test live check with ${escapeHtml(samp.label)}</button>`,
                )
                .join("")}
            </div>`
          : "";

      let initialFindingsHtml = "";
      if (s.missingMonthsSummary) {
        initialFindingsHtml += `<div class="gap-callout"><strong>Detected across uploads</strong> [${escapeHtml(s.aggregatedCoveredMonths.join(", ") || "none")}]. <strong>Missing</strong> [${escapeHtml(s.missingMonths.join(", "))}]. Upload the missing statements or explain the gap in chat.</div>`;
      }
      if (s.exception) {
        initialFindingsHtml += `<div class="exception-callout"><strong>Audited Exception Logged:</strong> "${escapeHtml(s.exception.reason)}" (reported by ${escapeHtml(s.exception.reportedBy)})</div>`;
      }
      if (s.uploads.length > 0) {
        initialFindingsHtml += s.uploads
          .map(
            (u) => `<div class="upload-audit-card">
              <div>Uploaded: <code>${escapeHtml(u.originalFilename)}</code> → Packet name: <code>${escapeHtml(u.renamedFilename)}</code></div>
              <ul class="checks-list">
                ${u.checks
                  .filter(c => c.check !== "month_coverage" || c.passed || s.missingMonths.length > 0)
                  .map(
                    (c) =>
                      `<li class="${c.passed ? "check-pass" : "check-fail"}">${c.passed ? "✓" : "✕"} <strong>${escapeHtml(c.check.replace(/_/g, " "))}:</strong> ${escapeHtml(c.summary)}</li>`,
                  )
                  .join("")}
              </ul>
            </div>`,
          )
          .join("");
      }
      if (s.uploads.length > 0) {
        const offer = renderSlotProDeliverableCardHtml(s, proCtaHref, {
          externalCheckout: proCheckoutExternal,
        });
        initialFindingsHtml = s.status === "verified" ? offer + initialFindingsHtml : initialFindingsHtml + offer;
      }

      return `<article class="slot-card" aria-labelledby="slot-title-${escapeHtml(s.slot.slotId)}">
        <div class="slot-card-header">
          <div>
            <h3 id="slot-title-${escapeHtml(s.slot.slotId)}">${escapeHtml(s.slot.title)}</h3>
            <p class="hint" style="margin:0.25rem 0 0.5rem;">${escapeHtml(s.slot.description)}</p>
            <div class="pill-row">${pills.join(" ")}</div>
          </div>
          <span id="slot-badge-${escapeHtml(s.slot.slotId)}" class="status-pill status-${escapeHtml(s.status)}">${escapeHtml(statusLabel)}</span>
        </div>

        ${requiredMonthsNoticeHtml}
        ${sampleButtonsHtml}

        <form id="upload-form-${escapeHtml(s.slot.slotId)}" data-slot-upload-form="${escapeHtml(s.slot.slotId)}" method="POST" action="/api/v1/portal/${encodeURIComponent(portal.token)}/upload">
          <div class="ci-dropzone" data-slot-dropzone="${escapeHtml(s.slot.slotId)}">
            <input
              type="file"
              id="file-${escapeHtml(s.slot.slotId)}"
              class="visually-hidden"
              data-slot-file="${escapeHtml(s.slot.slotId)}"
              multiple
              accept=".pdf,.xlsx,.csv,.txt,.json,.md,.xml,.html"
            >
            <label for="file-${escapeHtml(s.slot.slotId)}" class="ci-dropzone-label">
              <strong>Drop PDF, Excel (.xlsx), CSV, or text files here</strong>
              <span>or click to choose one or multiple files (up to 12 files, 512 KiB each)</span>
            </label>
          </div>
          <div id="batch-status-${escapeHtml(s.slot.slotId)}" class="ci-batch-status" aria-live="polite"></div>

          <details class="ci-paste-disclosure">
            <summary>Or paste statement / certificate text manually</summary>
            <div class="field" style="margin-block-start:0.65rem;">
              <label for="filename-${escapeHtml(s.slot.slotId)}">Original filename (renamed automatically in packet)</label>
              <input type="text" id="filename-${escapeHtml(s.slot.slotId)}" name="filename" value="${escapeHtml(s.slot.slotId)}_document.pdf" required>
            </div>

            <div class="field">
              <label for="content-${escapeHtml(s.slot.slotId)}">Extracted statement or certificate text</label>
              <span class="hint">Paste readable text directly if your PDF is a scanned image.</span>
              <textarea id="content-${escapeHtml(s.slot.slotId)}" name="contentText" placeholder="Paste statement or certificate text for ${escapeHtml(portal.clientEntityName)}..."></textarea>
            </div>

            <button type="submit">Verify pasted text</button>
          </details>

          <div style="display:flex; flex-wrap:wrap; gap:0.65rem; margin-block-start:0.65rem;">
            <button
              type="button"
              class="btn-secondary"
              data-open-exception="${escapeHtml(s.slot.slotId)}"
              data-slot-title="${escapeHtml(s.slot.title)}"
            >Document unavailable? Explain for reviewer</button>
          </div>
          <p id="upload-status-${escapeHtml(s.slot.slotId)}" role="status" class="hint" style="margin-block-start:0.5rem;"></p>
        </form>

        <div id="slot-findings-${escapeHtml(s.slot.slotId)}" aria-live="polite">${initialFindingsHtml}</div>
      </article>`;
    })
    .join("");

  const chatHtml = portal.chatMessages
    .map(
      (m) => `<div class="chat-bubble chat-${escapeHtml(m.role)}">
        <div class="chat-role">${m.role === "assistant" ? "ClearIntake Verification Assistant" : "You (Client)"}</div>
        <div class="chat-body">${escapeHtml(m.content).replace(/\n/g, "<br>")}</div>
      </div>`,
    )
    .join("");

  const packetHtml = portal.packet
    ? `<div class="packet-receipt">
        <h3>Verified Packet Ready (${escapeHtml(portal.packet.packetId)})</h3>
        <p>All renamed files and verified fields are prepared for monday.com board <code>${escapeHtml(portal.mondayBoardId)}</code> / item <code>${escapeHtml(portal.mondayItemId)}</code>.</p>
        <a class="btn-secondary" href="/api/v1/portal/${encodeURIComponent(portal.token)}/packet" target="_blank" rel="noopener">Download verified JSON packet &amp; monday.com receipt</a>
      </div>${renderPacketFinalizedProCardHtml(portal.clientEntityName, proCtaHref, {
        externalCheckout: proCheckoutExternal,
      })}`
    : "";

  const exportBase = `/api/v1/portal/${encodeURIComponent(portal.token)}/export`;
  const bodyHtml = `
    <div id="portal-app" data-portal-token="${escapeHtml(portal.token)}" data-entity-name="${escapeHtml(portal.clientEntityName)}" data-is-reviewer="${isReviewer ? "true" : "false"}"${proCheckoutExternal ? ` data-polar-checkout-url="${escapeHtml(proCtaHref)}"` : ""}>
      <div class="context-strip" role="status">
        <span>Zero-login verification portal for <strong>${escapeHtml(portal.clientEntityName)}</strong> (${escapeHtml(portal.clientName)}) — ${isReviewer ? "Authenticated Reviewer View" : "no monday.com login needed"}</span>
        <span>Checklist: <strong>${escapeHtml(portal.template.name)}</strong></span>
      </div>

      <section class="panel-card" style="margin-block-end:1.5rem;" aria-labelledby="progress-heading">
        <h1 id="progress-heading" style="font-size:1.35rem; margin-block:0 0.4rem;">Verify your onboarding packet for ${escapeHtml(portal.clientEntityName)}</h1>
        <p id="portal-progress-label" style="margin:0 0 0.5rem; font-weight:600;">${portal.completedSlots} of ${portal.totalRequiredSlots} required document slots verified or accounted for (${portal.completionPercent}% ready for packet handoff)</p>
        <progress id="portal-progress-bar" max="100" value="${portal.completionPercent}"></progress>
        <div class="ci-export-bar" aria-label="Download onboarding deliverables">
          <span class="ci-export-label">Exports:</span>
          <a class="btn-secondary ci-export-link" href="${exportBase}/xlsx">Download Readiness Workbook</a>
          <a class="btn-secondary ci-export-link" href="${exportBase}/csv">Download monday.com CSV</a>
          <details style="display:inline-block;">
            <summary style="cursor:pointer;font-size:0.82rem;font-weight:600;">More formats</summary>
            <span style="display:inline-flex;flex-wrap:wrap;gap:0.45rem;margin-block-start:0.35rem;">
              <a class="btn-secondary ci-export-link" href="${exportBase}/followup">Client Follow-Up Email Draft</a>
              <a class="btn-secondary ci-export-link" href="${exportBase}/audit-html">Printable Compliance Summary</a>
            </span>
          </details>
        </div>
      </section>

      <div class="portal-grid">
        <section aria-label="Required document verification slots">
          ${slotsHtml}

          <div class="panel-card">
            <h2>Finalize &amp; Deliver Verified Packet</h2>
            <p class="hint">Once every required slot above is verified or carries a reviewer-approved waiver, finalize your packet to sync renamed files, Tax IDs, COI dates, and balances to monday.com.</p>
            <button type="button" id="finalize-packet-btn" class="btn-primary">Finalize verified packet &amp; sync to monday.com</button>
            <p id="finalize-feedback" role="status" class="hint" style="margin-block-start:0.5rem;"></p>
            <div id="packet-receipt-box" aria-live="polite">${packetHtml}</div>
          </div>
        </section>

        <aside class="panel-card chat-panel" aria-labelledby="assistant-heading">
          <h2 id="assistant-heading">Intake Verification Assistant</h2>
          <p class="hint">Ask about missing months, COI expiration, Tax ID check digits, or prepare an exception or follow-up email.</p>
          <div id="portal-chat-island-root"></div>
          <details class="ci-legacy-chat-fallback" style="margin-block-start:0.75rem;">
            <summary style="cursor:pointer;font-size:0.82rem;color:var(--text-muted);">View verification activity log</summary>
            <div id="portal-chat-log" class="chat-log" role="log" aria-live="polite" style="margin-block-start:0.5rem;">${chatHtml}</div>
          </details>
        </aside>
      </div>

      <dialog id="exception-dialog" closedby="any" aria-labelledby="exception-dialog-heading">
        <h1 id="exception-dialog-heading" style="font-size:1.2rem; margin-block-start:0;">Log Exception for <span id="exception-slot-title">Document Slot</span></h1>
        <p class="hint">Attached directly to your reviewer's packet and monday.com item update.</p>
        <form id="exception-dialog-form" method="POST">
          <input type="hidden" id="exception-slot-id" name="slotId" value="">
          <div class="field">
            <label for="exception-reason">Business reason why this document or month range is unavailable <span aria-hidden="true">*</span></label>
            <textarea id="exception-reason" name="reason" required minlength="6" placeholder="Operating account closed on 28 June 2026; funds moved to primary treasury account."></textarea>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:0.65rem;">
            <button type="submit">Save exception note</button>
            <button type="button" onclick="this.closest('dialog').close()">Cancel</button>
          </div>
        </form>
      </dialog>

      <footer class="viral-footer">
        <a class="viral-badge" href="/?utm_source=client_portal&utm_medium=viral_badge">
          <span class="brand-mark" style="inline-size:1.45rem; block-size:1.45rem; font-size:0.75rem;" aria-hidden="true">CI</span>
          <span>Document verification powered by ClearIntake — Automate client document collection on monday.com or standalone web</span>
        </a>
      </footer>
    </div>
  `;

  return renderShell({
    title: `${portal.clientEntityName} — ClearIntake Document Verification Portal`,
    currentPath: `/p/${portal.token}`,
    bodyHtml,
    scriptUrl: "/assets/portal.js",
  });
}

export function renderInvalidPortalPage(): string {
  return renderShell({
    title: "Portal Link Expired or Invalid — ClearIntake",
    currentPath: "/p/invalid",
    bodyHtml: `<section class="prose-card">
      <h1>This client verification portal link is invalid, expired, or has been revoked</h1>
      <p>To protect confidential tax, banking, and KYB records, ClearIntake portal links are cryptographically signed and expire automatically after their onboarding window closes.</p>
      <p>Ask your accountant, legal reviewer, or onboarding coordinator to issue a fresh link from ClearIntake.</p>
      <p><a class="btn-secondary" href="/">Open ClearIntake Studio</a></p>
    </section>`,
  });
}

export function renderHowToUsePage(): string {
  return renderShell({
    title: "How to Use ClearIntake — monday.com & Standalone Setup Guide",
    currentPath: "/how-to-use",
    bodyHtml: `<article class="prose-card">
      <h1>How to Set Up ClearIntake on monday.com Boards &amp; Standalone Web</h1>
      <p>ClearIntake stops weeks of chasing clients for missing bank statement months, mistyped PAN/GSTIN/EIN/VAT/IBAN numbers, and unsigned agreements.</p>

      <h2>1. Connect as a monday.com Board View or Item View (or use Standalone Studio)</h2>
      <p>Install ClearIntake from your monday.com app listing and add the <strong>ClearIntake Verification Studio</strong> Board View. When opened inside monday.com, it automatically reads your active workspace account, board, and item. Teams without monday.com can use the same studio directly here.</p>

      <h2>2. Turn Plain-English Onboarding Checklists into Exact Rules</h2>
      <p>Describe what you need in plain English — for example, <em>"Collect 6 months of bank statements (Apr 2026–Sep 2026), PAN or EIN tax certificate, and signed engagement letter; verify entity name matches client record and extract Tax ID + Total Closing Balance into monday columns."</em> ClearIntake generates contiguous month-coverage checks, Tax ID check-digit checks (Indian PAN, GSTIN, IRS EIN campus prefixes, EU/UK VAT, IBAN), entity-name consistency rules, and signature checks.</p>

      <h2>3. Share Signed Zero-Login External Client Portal Links</h2>
      <p>Issue a signed link (<code>/p/:portalToken</code>) tied to any monday.com item. External clients require zero login and zero monday.com seats. As they upload statements or certificates, ClearIntake guides them through any missing months (such as <em>"Jul–Sep 2026 missing"</em>) or logs audited exception notes when an account closed early.</p>

      <h2>4. Receive Renamed Structured Packets &amp; Automated monday.com Sync</h2>
      <p>Once 100% of required slots are verified or carry a logged exception reason, ClearIntake renames filenames canonically and syncs extracted fields back to your monday.com item.</p>

      <h2>5. Walkthrough &amp; Support</h2>
      <ul>
        <li><strong>Zero-Login Animated Walkthrough:</strong> Visit <a href="/demo-video"><code>/demo-video</code></a> for a 3-step visual walkthrough.</li>
        <li><strong>Customer &amp; Engineering Support:</strong> <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> (PiStack Engineering).</li>
      </ul>
    </article>`,
  });
}

export function renderPrivacyPage(): string {
  return renderShell({
    title: "Privacy & Workspace Data Isolation Policy — ClearIntake",
    currentPath: "/privacy",
    bodyHtml: `<article class="prose-card">
      <h1>ClearIntake Privacy &amp; Workspace Data Isolation Policy</h1>
      <p>Effective Date: December 12, 2026</p>

      <h2>1. Per-Workspace Storage Isolation</h2>
      <p>Every firm workspace routes to its own isolated storage instance. Templates, portal signing keys, verification audit logs, extracted fields, and chat transcripts are never commingled across firms.</p>

      <h2>2. Signed Portal Access &amp; Minimal Data Retention</h2>
      <p>External client portal links (<code>/p/:portalToken</code>) are protected with per-workspace 256-bit HMAC-SHA256 signatures and expire automatically. Only extracted metadata, content hashes, and short verification previews needed for checklist auditing are stored.</p>

      <h2>3. Zero Model Training</h2>
      <p>Checklist parsing and intake assistant prompts run ephemerally within your workspace's monthly cap and are never used to train foundation models.</p>

      <h2>4. Data Subject Rights &amp; Deletion Requests</h2>
      <p>Workspace administrators and external clients may request immediate portal revocation or workspace purge at any time via <a href="/support">/support</a> or <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>
    </article>`,
  });
}

export function renderTermsPage(): string {
  return renderShell({
    title: "Terms of Service — ClearIntake",
    currentPath: "/terms",
    bodyHtml: `<article class="prose-card">
      <h1>ClearIntake Terms of Service</h1>
      <p>Effective Date: December 12, 2026</p>

      <h2>1. Service Scope</h2>
      <p>ClearIntake provides automated document completeness, contiguous month-coverage, Tax ID checksum (PAN, GSTIN, EIN, VAT, IBAN), and entity-consistency verification tools for professional services firms. Final statutory, legal, tax, and KYC sign-off remains the responsibility of the reviewing firm.</p>

      <h2>2. External Client Submissions &amp; Audited Exceptions</h2>
      <p>Firms issuing external portal links authorize their clients to upload onboarding records and log exception explanations through those signed links. Keep portal URLs confidential to the intended recipient.</p>

      <h2>3. Subscriptions &amp; Plan Quotas</h2>
      <p>Workspaces operate under a hard monthly usage cap determined by their active plan tier. Checksum and date-coverage verification never incur surprise overage charges.</p>
    </article>`,
  });
}

export function renderSupportPage(): string {
  return renderShell({
    title: "Support & Troubleshooting — ClearIntake",
    currentPath: "/support",
    bodyHtml: `<article class="prose-card">
      <h1>ClearIntake Support &amp; Troubleshooting</h1>
      <p>Need help configuring monday.com column mappings, GSTIN/EIN/VAT/IBAN checksum rules, or workspace billing? Reach our support team below.</p>

      <h2>Common Checks</h2>
      <ul>
        <li><strong>Missing statement month alerts:</strong> Ensure uploaded bank or ad-spend statements include month/year headers or transaction dates covering every month in the required range, or log an audited exception note in the portal chat.</li>
        <li><strong>monday.com live sync vs packet receipt:</strong> Configure your <code>MONDAY_API_TOKEN</code> Worker secret (or run inside an authenticated monday.com board view) to push live column updates; otherwise ClearIntake includes the exact column update payload inside the verified packet receipt.</li>
      </ul>

      <h2>Support Contact</h2>
      <p>Email: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> · Response within 1 business day (4 hours for Pro workspaces).</p>
    </article>`,
  });
}

export function renderMondayPricingPage(): string {
  return renderShell({
    title: "Native monday.com Pricing — ClearIntake",
    currentPath: "/monday-pricing",
    bodyHtml: renderMondayPricingBodyHtml(),
  });
}

export function renderPricingPage(options?: { polarCheckoutUrl?: string | null }): string {
  return renderShell({
    title: "Pricing (monday.com Native & Standalone Web) — ClearIntake",
    currentPath: "/pricing",
    bodyHtml: renderDualPricingBodyHtml(options?.polarCheckoutUrl),
  });
}

export function renderDemoVideoPage(): string {
  return renderShell({
    title: "3-Step Animated Product Walkthrough — ClearIntake",
    currentPath: "/demo-video",
    bodyHtml: renderDemoVideoBodyHtml(),
  });
}

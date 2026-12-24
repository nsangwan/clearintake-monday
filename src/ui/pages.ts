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
    { href: "/", label: "Firm Studio (compile checklists & issue links)" },
    { href: "/monday-pricing", label: "monday Pricing (native seat tiers)" },
    { href: "/demo-video", label: "3-Step Demo (animated walkthrough)" },
    { href: "/how-to-use", label: "Setup Guide (connect monday.com boards)" },
    { href: "/privacy", label: "Privacy Policy (workspace data isolation)" },
    { href: "/terms", label: "Service Terms (verification & billing rules)" },
    { href: "/support", label: "Support Hub (troubleshoot sync & portals)" },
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
  <meta name="description" content="Collect and check client onboarding documents automatically. Verify contiguous month coverage, Tax IDs, and entity names via a zero-login client link synced to monday.com.">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  ${params.currentPath.startsWith("/p/") ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${CLEARINTAKE_BASE_URL}${escapeHtml(params.currentPath)}">`}
  <link rel="stylesheet" href="/assets/styles.css">
</head>
<body>
  <header class="top-header">
    <div class="top-header-inner">
      <a class="brand-link" href="/" aria-label="Return to ClearIntake Firm Verification Studio">
        <span class="brand-mark" aria-hidden="true">CI</span>
        <span>ClearIntake · AI Client Document Verification</span>
      </a>
      <nav aria-label="ClearIntake primary navigation">
        <ul class="nav-links">${navHtml}</ul>
      </nav>
    </div>
  </header>
  <main class="page-shell">
    ${params.bodyHtml}
    <footer class="hint">We keep anonymous run counts and check results for 30 days to improve ClearIntake.${!params.currentPath.startsWith("/monday") && params.currentPath !== "/board-view" ? ' · <a href="https://hub.pistacks.com">by PiStack</a>' : ""}</footer>
  </main>
  <script>${feedbackScript}</script>
  ${params.scriptUrl ? `<script src="${params.scriptUrl}" defer></script>` : ""}
  ${params.inlineScript ? `<script>${params.inlineScript}</script>` : ""}
  <script defer src="https://ops.pistacks.com/beacon.js?v=1.0.1" data-app="clearintake-monday"></script>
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
          <p>Check your inbox for your <code>CINT-</code> license key, set your firm's workspace identifier in Step 1 below, and open <strong>Activate Polar License Key</strong> to unlock unlimited monthly document checks and custom packet webhooks.</p>
        </div>
        <button type="button" id="dismiss-checkout-banner" class="btn-secondary checkout-dismiss-btn" aria-label="Dismiss checkout confirmation">Dismiss</button>
      </div>`
    : "";

  const standaloneUpgradeHtml = isBoardView
    ? ""
    : `<section id="standalone-upgrade-bar" class="upgrade-bar" aria-labelledby="standalone-upgrade-heading">
        <div>
          <h2 id="standalone-upgrade-heading">Standalone Firm Pro ($49/mo) &amp; B2B Invoicing</h2>
          <p class="hint" style="margin:0;">Unlock unlimited monthly document checks, unlimited active client portals, and custom JSON packet webhooks. Pay by card via Polar or request a Wise bank transfer invoice in USD, EUR, GBP, or CAD.</p>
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
      </section>`;

  const wiseDialogHtml = isBoardView
    ? ""
    : `<dialog id="wise-invoice-dialog" closedby="any" aria-labelledby="wise-dialog-title">
        <h1 id="wise-dialog-title" style="font-size:1.2rem; margin-block-start:0;">Request a Wise B2B Invoice</h1>
        <p class="hint">We issue multi-currency Wise bank transfer invoices (USD, EUR, GBP, or CAD) within 1 business day so your finance team can pay by local bank transfer.</p>
        <form id="wise-invoice-form" action="/api/v1/lead" method="POST" novalidate>
          <div class="visually-hidden" aria-hidden="true">
            <label for="wise-website">Website</label>
            <input type="text" id="wise-website" name="website" tabindex="-1" autocomplete="off">
          </div>
          <div class="field">
            <label for="wise-email">Work email address for invoice delivery <span aria-hidden="true">*</span></label>
            <input type="email" id="wise-email" name="email" required maxlength="254" autocomplete="email" autofocus placeholder="finance@yourfirm.com">
          </div>
          <div class="field">
            <label for="wise-company">Firm or company legal name <span aria-hidden="true">*</span></label>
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
              <label for="wise-currency">Billing currency</label>
              <select id="wise-currency" name="currency">
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="CAD">CAD ($)</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="wise-notes">PO number, billing entity, or seat notes (optional)</label>
            <textarea id="wise-notes" name="notes" maxlength="1000" placeholder="Example: Annual invoice for 10 onboarding coordinators, PO #2026-114."></textarea>
          </div>
          <div id="wise-form-feedback" aria-live="polite"></div>
          <div style="display:flex; flex-wrap:wrap; gap:0.65rem; margin-block-start:0.75rem;">
            <button type="submit" id="wise-submit-btn">Send Wise invoice request</button>
          </div>
        </form>
        ${feedback}
        <button type="button" id="close-wise-dialog-btn" style="margin-top:14px">Cancel</button>
      </dialog>`;

  const demoCardsHtml = DEMO_TEMPLATES.map(
    (tpl) => `<article class="demo-card">
      <div>
        <h2>${escapeHtml(tpl.name)}</h2>
        <p>${escapeHtml(tpl.sourcePrompt)}</p>
      </div>
      <button
        type="button"
        data-demo-template-id="${escapeHtml(tpl.templateId)}"
        data-demo-name="${escapeHtml(tpl.name)}"
        data-demo-prompt="${escapeHtml(tpl.sourcePrompt)}"
      >Load '${escapeHtml(tpl.name)}' (${tpl.slots.length} document checks)</button>
    </article>`,
  ).join("");

  const bodyHtml = `
    <div id="studio-app" data-board-view="${isBoardView ? "true" : "false"}">
    ${checkoutBannerHtml}
    <div class="context-strip" role="status">
      <span id="monday-sdk-status">${
        isBoardView
          ? "Initializing monday.com Board View SDK handshake to bind board columns and selected items..."
          : "Standalone Web Firm Studio active — also runs natively inside monday.com Board & Item Views via /board-view"
      }</span>
      <span id="token-budget-summary">Ready to check client documents</span>
    </div>

    <section class="hero-block">
      <h1>Stop chasing incomplete, wrong-date, or mismatched client onboarding documents</h1>
      <p>Type your onboarding requirements in plain English. ClearIntake checks contiguous month coverage, PAN/GSTIN/EIN/VAT/IBAN numbers, and legal entity names automatically — then gives you a zero-login client upload link that syncs completed packets back to monday.com.</p>
    </section>

    ${standaloneUpgradeHtml}

    <section aria-labelledby="demo-presets-heading">
      <h2 id="demo-presets-heading">Start from a 1-click production verification template (loads rules into compiler & portal creator)</h2>
      <div class="demo-grid">${demoCardsHtml}</div>
    </section>

    <div class="studio-grid">
      <section class="panel-card" aria-labelledby="step1-heading">
        ${isBoardView ? "" : `<details id="license-panel" hidden>
          <summary>Activate Polar License Key</summary>
          <form id="license-form" method="post">
            <div class="field">
              <label for="license-key">ClearIntake Pro license key</label>
              <span class="hint" id="license-hint">Set your firm’s workspace identifier below before activating. The demo workspace is shared.</span>
              <input id="license-key" type="password" placeholder="CINT-..." autocomplete="off" required maxlength="255" aria-describedby="license-hint">
            </div>
            <button type="submit" class="btn-primary">Activate Pro</button>
            <p role="status" id="license-status"></p>
          </form>
        </details>`}
        <form id="compile-form" action="/api/v1/compile-template" method="POST" aria-labelledby="step1-heading" novalidate>
          <fieldset>
            <legend id="step1-heading">Step 1: Set Your Document Checklist</legend>

            <details style="margin-block-end:0.75rem;"><summary style="cursor:pointer;font-weight:600;">Workspace slug (optional)</summary>
            <div class="field" style="margin-block-start:0.65rem;">
              <label for="workspace-id">Firm workspace slug <span aria-hidden="true">*</span></label>
              <span id="ws-hint" class="hint">Auto-filled from your monday.com account ID when embedded, or enter your firm workspace slug (letters, numbers, hyphens).</span>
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
              <label for="template-name">Checklist title displayed to your onboarding team and on the client verification header <span aria-hidden="true">*</span></label>
              <span id="tpl-name-hint" class="hint">Example: FY26 Corporate Tax & 6-Month Bank Onboarding Packet</span>
              <input
                type="text"
                id="template-name"
                name="name"
                value="${escapeHtml(defaultDemo.name)}"
                required
                minlength="4"
                maxlength="120"
                aria-describedby="tpl-name-hint"
                data-error="tpl-name-error"
              >
              <div id="tpl-name-error" class="error-msg" hidden>Enter a descriptive checklist title of at least 4 characters so clients recognize what packet they are completing.</div>
            </div>

            <div class="field">
              <label for="checklist-prompt">Plain-English document requirements to compile into contiguous month checks, Tax ID checksums, and monday.com column mappings <span aria-hidden="true">*</span></label>
              <span id="prompt-hint" class="hint">Include date ranges (e.g. Apr 2026–Sep 2026), Tax IDs (PAN, GSTIN, EIN, VAT, IBAN), signature expectations, and entity matching rules.</span>
              <textarea
                id="checklist-prompt"
                name="prompt"
                required
                minlength="20"
                aria-describedby="prompt-hint"
                data-error="prompt-error"
              >${escapeHtml(defaultDemo.sourcePrompt)}</textarea>
              <div id="prompt-error" class="error-msg" hidden>Describe the required documents and verification expectations in at least 20 characters so exact verification rules can be compiled.</div>
            </div>

            <div style="display:flex; flex-wrap:wrap; gap:0.65rem;">
              <button type="submit">Save checklist rules</button>
              <button type="button" id="inspect-spec-btn">Preview checklist rules</button>
            </div>
            <p id="compile-status" role="status" class="hint" style="margin-block-start:0.65rem;"></p>
          </fieldset>
        </form>
        <div id="compiled-spec-preview" aria-live="polite"></div>
      </section>

      <section class="panel-card" aria-labelledby="step2-heading">
        <form id="create-portal-form" action="/api/v1/portals" method="POST" aria-labelledby="step2-heading" novalidate>
          <fieldset>
            <legend id="step2-heading">Step 2: Issue Signed Zero-Login External Client Portal Link</legend>

            <div class="field">
              <label for="portal-template-id">Compiled checklist governing which document slots and checksums this client must pass <span aria-hidden="true">*</span></label>
              <span id="sel-hint" class="hint">Choose any compiled workspace checklist or 1-click firm template.</span>
              <select id="portal-template-id" name="templateId" required aria-describedby="sel-hint">
                <option value="${escapeHtml(defaultDemo.templateId)}">${escapeHtml(defaultDemo.name)}</option>
              </select>
            </div>

            <div class="field">
              <label for="client-entity-name">Expected client legal entity name verified across every uploaded bank statement, tax certificate, and agreement <span aria-hidden="true">*</span></label>
              <span id="entity-hint" class="hint">Catches personal or wrong-subsidiary uploads immediately before your team reviews them.</span>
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
              <div id="entity-error" class="error-msg" hidden>Enter the client legal entity name (at least 2 characters) so ClearIntake can verify name consistency across uploads.</div>
            </div>

            <div class="field">
              <label for="client-contact-name">Client contact full name greeted by the conversational verification assistant <span aria-hidden="true">*</span></label>
              <span id="contact-hint" class="hint">Used in the portal welcome header and attributed on any logged exception notes.</span>
              <input
                type="text"
                id="client-contact-name"
                name="clientName"
                value="Priya Nair"
                autocomplete="name"
                required
                minlength="2"
                aria-describedby="contact-hint"
                data-error="contact-error"
              >
              <div id="contact-error" class="error-msg" hidden>Enter the client contact's name so logged exceptions and portal updates are properly attributed.</div>
            </div>

            <details style="margin-block-end:0.75rem;"><summary style="cursor:pointer;font-weight:600;">Optional: Contact email &amp; monday.com board/item IDs</summary>
            <div class="field" style="margin-block-start:0.65rem;">
              <label for="client-contact-email">Client contact email (optional)</label>
              <span id="email-hint" class="hint">Optional if sharing the upload link directly in chat or email.</span>
              <input
                type="email"
                id="client-contact-email"
                name="clientEmail"
                value="priya.nair@acmelogistics.example"
                autocomplete="email"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                aria-describedby="email-hint"
                data-error="email-error"
              >
              <div id="email-error" class="error-msg" hidden>Enter a valid email address in the format name@company.com or leave this optional field empty.</div>
            </div>

            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 0.75rem;">
              <div class="field">
                <label for="monday-board-id">Target monday.com Board ID receiving synced status & fields <span aria-hidden="true">*</span></label>
                <input type="text" id="monday-board-id" name="mondayBoardId" value="78420190" required autocorrect="off" spellcheck="false">
              </div>
              <div class="field">
                <label for="monday-item-id">Target monday.com Item ID <span aria-hidden="true">*</span></label>
                <input type="text" id="monday-item-id" name="mondayItemId" value="99201455" required autocorrect="off" spellcheck="false">
              </div>
            </div>
            </details>

            <button type="submit">Create zero-login client upload link</button>
            <div id="portal-created-banner" role="status" aria-live="polite"></div>
          </fieldset>
        </form>
      </section>
    </div>

    <section aria-labelledby="portals-table-caption">
      <div tabindex="0" role="region" aria-labelledby="portals-table-caption" class="table-wrapper">
        <table>
          <caption id="portals-table-caption">Active & Completed Client Document Verification Portals in This Workspace</caption>
          <thead>
            <tr>
              <th scope="col">Client Legal Entity & Contact</th>
              <th scope="col">Compiled Verification Checklist</th>
              <th scope="col">Bound monday.com Board / Item</th>
              <th scope="col">Live Slot Verification Progress</th>
              <th scope="col">External Client Portal Access</th>
            </tr>
          </thead>
          <tbody id="portals-tbody">
            <tr>
              <td colspan="5">Loading workspace client verification portals...</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <dialog id="spec-dialog" closedby="any" aria-labelledby="spec-dialog-title">
      <h1 id="spec-dialog-title" style="font-size:1.2rem; margin-block-start:0;">Checklist Verification Rules</h1>
      <p class="hint">These structured JSON rules check Tax IDs, contiguous statement months, and monday.com status columns.</p>
      <div id="spec-dialog-body"></div>
      <form method="dialog" style="margin-block-start:1rem;">
        <button type="submit" autofocus>Close rule specification inspector and return to Firm Studio</button>
      </form>
    </dialog>
    ${wiseDialogHtml}
    </div>
  `;

  return renderShell({
    title: "ClearIntake Firm Verification Studio — monday.com & Standalone Onboarding",
    currentPath,
    bodyHtml,
    scriptUrl: "/assets/studio.js",
  });
}

function formatShortMonth(ym: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(ym.trim());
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
  options?: { polarCheckoutUrl?: string | null },
): string {
  const polarCheckoutUrl = options?.polarCheckoutUrl || null;
  const proCtaHref = polarCheckoutUrl ?? "/checkout/pro";
  const proCheckoutExternal = Boolean(polarCheckoutUrl);
  const samplesBySlot = buildPortalSamplePayloads(portal.clientEntityName);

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
          `<span class="rule-pill">Checksum verified: ${escapeHtml(s.slot.allowedTaxIdTypes.join(" / "))}</span>`,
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
      if (s.slot.minPages > 1) {
        pills.push(`<span class="rule-pill">Minimum ${s.slot.minPages} pages</span>`);
      }

      const statusLabel =
        s.status === "verified"
          ? "Verified — ready for packet"
          : s.status === "exception_logged"
            ? "Exception note logged for reviewer"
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
        initialFindingsHtml += `<div class="gap-callout"><strong>Contiguous Date-Coverage Alert:</strong> Verified [${escapeHtml(s.aggregatedCoveredMonths.join(", ") || "none")}], ${escapeHtml(s.missingMonthsSummary)}. Upload the missing months into this slot or log an exception reason.</div>`;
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
        initialFindingsHtml += renderSlotProDeliverableCardHtml(s, proCtaHref, {
          externalCheckout: proCheckoutExternal,
        });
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
          <div class="field">
            <label for="file-${escapeHtml(s.slot.slotId)}">Choose a PDF, CSV, or text document from your computer to extract text for instant verification</label>
            <input type="file" id="file-${escapeHtml(s.slot.slotId)}" data-slot-file="${escapeHtml(s.slot.slotId)}" accept=".pdf,.txt,.csv,.json,.md,.xml,.html">
          </div>

          <div class="field">
            <label for="filename-${escapeHtml(s.slot.slotId)}">Original document filename (used to generate your reviewer's canonical renamed packet file)</label>
            <input type="text" id="filename-${escapeHtml(s.slot.slotId)}" name="filename" value="${escapeHtml(s.slot.slotId)}_document.pdf" required>
          </div>

          <div class="field">
            <label for="content-${escapeHtml(s.slot.slotId)}">Document text / statement contents inspected in real time for date ranges, Tax IDs, entity names, and signatures</label>
            <span class="hint">Auto-filled when you pick a file above, or paste statement / tax certificate text directly here.</span>
            <textarea id="content-${escapeHtml(s.slot.slotId)}" name="contentText" required placeholder="Paste or load statement / certificate text for ${escapeHtml(portal.clientEntityName)}..."></textarea>
          </div>

          <div style="display:flex; flex-wrap:wrap; gap:0.65rem;">
            <button type="submit">Verify document against slot checksum, date-coverage, and entity rules now</button>
            <button
              type="button"
              data-open-exception="${escapeHtml(s.slot.slotId)}"
              data-slot-title="${escapeHtml(s.slot.title)}"
            >Document or month unavailable? Log an audited exception note for your reviewer</button>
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
        <h3>Verified Structured Packet Compiled (${escapeHtml(portal.packet.packetId)})</h3>
        <p>All renamed files and verified fields are synced for monday.com board <code>${escapeHtml(portal.mondayBoardId)}</code> / item <code>${escapeHtml(portal.mondayItemId)}</code>.</p>
        <a class="btn-secondary" href="/api/v1/portal/${encodeURIComponent(portal.token)}/packet" target="_blank" rel="noopener">Download verified structured JSON packet & monday.com GraphQL receipt</a>
      </div>${renderPacketFinalizedProCardHtml(portal.clientEntityName, proCtaHref, {
        externalCheckout: proCheckoutExternal,
      })}`
    : "";

  const bodyHtml = `
    <div id="portal-app" data-portal-token="${escapeHtml(portal.token)}"${proCheckoutExternal ? ` data-polar-checkout-url="${escapeHtml(proCtaHref)}"` : ""}>
      <div class="context-strip" role="status">
        <span>Zero-login client verification portal for <strong>${escapeHtml(portal.clientEntityName)}</strong> (Contact: ${escapeHtml(portal.clientName)}) — no monday.com account or seat required</span>
        <span>Checklist: <strong>${escapeHtml(portal.template.name)}</strong></span>
      </div>

      <section class="panel-card" style="margin-block-end:1.5rem;" aria-labelledby="progress-heading">
        <h1 id="progress-heading" style="font-size:1.35rem; margin-block:0 0.4rem;">Verify your onboarding packet for ${escapeHtml(portal.clientEntityName)} in one visit</h1>
        <p id="portal-progress-label" style="margin:0 0 0.5rem; font-weight:600;">${portal.completedSlots} of ${portal.totalRequiredSlots} required document slots verified or accounted for (${portal.completionPercent}% ready for packet handoff)</p>
        <progress id="portal-progress-bar" max="100" value="${portal.completionPercent}"></progress>
      </section>

      <div class="portal-grid">
        <section aria-label="Required document verification slots">
          ${slotsHtml}

          <div class="panel-card">
            <h2>Complete & Deliver Renamed Verified Packet</h2>
            <p class="hint">Once every required slot above is verified (or has an audited exception explanation logged), finalize your packet to rename files canonically and sync extracted Tax IDs, balances, and dates to your reviewer's monday.com board.</p>
            <button type="button" id="finalize-packet-btn" class="btn-primary">Finalize verified document packet and sync extracted fields to your reviewer's monday.com board</button>
            <p id="finalize-feedback" role="status" class="hint" style="margin-block-start:0.5rem;"></p>
            <div id="packet-receipt-box" aria-live="polite">${packetHtml}</div>
          </div>
        </section>

        <aside class="panel-card chat-panel" aria-labelledby="assistant-heading">
          <h2 id="assistant-heading">Interactive AI Intake Verification Assistant</h2>
          <p class="hint">Ask why a checksum or date range failed, or tell the assistant if an account closed early so an exception note is logged automatically.</p>
          <div id="portal-chat-log" class="chat-log" role="log" aria-live="polite">${chatHtml}</div>

          <form id="portal-chat-form" action="/api/v1/portal/${encodeURIComponent(portal.token)}/chat" method="POST">
            <div class="field">
              <label for="portal-chat-input">Your question or missing-document exception explanation for the intake assistant</label>
              <span class="hint">Press Enter to send (Shift+Enter adds a line break; IME character composition is preserved safely).</span>
              <textarea
                id="portal-chat-input"
                name="message"
                required
                placeholder="Example: That HDFC operating account closed in June 2026, please log an exception note for Jul–Sep 2026."
              ></textarea>
            </div>
            <button type="submit">Send question or exception explanation to the intake assistant so blockers are resolved or logged</button>
          </form>
        </aside>
      </div>

      <dialog id="exception-dialog" closedby="any" aria-labelledby="exception-dialog-heading">
        <h1 id="exception-dialog-heading" style="font-size:1.2rem; margin-block-start:0;">Log Audited Exception Explanation for <span id="exception-slot-title">Document Slot</span></h1>
        <p class="hint">Your explanation is attached directly to the reviewer's packet and monday.com board update so onboarding isn't blocked when a document legitimately doesn't exist.</p>
        <form id="exception-dialog-form" method="POST">
          <input type="hidden" id="exception-slot-id" name="slotId" value="">
          <div class="field">
            <label for="exception-reason">Specific business reason why this document or month range cannot be uploaded <span aria-hidden="true">*</span></label>
            <textarea id="exception-reason" name="reason" required minlength="6" placeholder="Example: Operating account closed on 28 June 2026; funds moved to primary treasury account."></textarea>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:0.65rem;">
            <button type="submit">Save audited exception explanation and mark this slot accounted for</button>
            <button type="button" onclick="this.closest('dialog').close()">Cancel and return to document upload</button>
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
      <p>To protect confidential tax, banking, and KYB records, ClearIntake portal links are cryptographically signed with HMAC-SHA256 and expire automatically after their onboarding window closes.</p>
      <p>Ask your accountant, legal reviewer, or onboarding coordinator to issue a fresh signed portal link from their ClearIntake Firm Verification Studio.</p>
      <p><a class="btn-secondary" href="/">Open ClearIntake Firm Verification Studio to issue a new signed client portal link</a></p>
    </section>`,
  });
}

export function renderHowToUsePage(): string {
  return renderShell({
    title: "How to Use ClearIntake — monday.com & Standalone Setup Guide",
    currentPath: "/how-to-use",
    bodyHtml: `<article class="prose-card">
      <h1>How to Set Up ClearIntake on monday.com Boards & Standalone Web</h1>
      <p>ClearIntake eliminates weeks of chasing clients for missing bank statement months, mistyped PAN/GSTIN/EIN/VAT/IBAN numbers, and unsigned agreements.</p>

      <h2>1. Connect as a monday.com Board View or Item View (or use Standalone Studio)</h2>
      <p>Install ClearIntake from your monday.com app manifest (<code>/monday-app-manifest.json</code>) and add the <strong>ClearIntake Verification Studio</strong> Board View pointing to <code>/board-view</code>. When opened inside monday.com, <code>monday-sdk-js</code> automatically reads your active workspace account ID, board ID, and item ID. Teams without monday.com can use the exact same studio directly at <code>/</code>.</p>

      <h2>2. Compile Plain-English Onboarding Checklists into Automated Rules</h2>
      <p>Describe what you need in plain English — for example, <em>"Collect 6 months of bank statements (Apr 2026–Sep 2026), PAN or EIN tax certificate, and signed engagement letter; verify entity name matches client record and extract Tax ID + Total Closing Balance into monday columns."</em> ClearIntake compiles contiguous month-coverage checks, mathematical Tax ID checksums (Indian PAN, Mod-36 GSTIN, IRS EIN campus prefixes, EU/UK VAT, ISO-7064 Mod-97 IBAN), entity-name consistency rules, and signature verification.</p>

      <h2>3. Share Signed Zero-Login External Client Portal Links</h2>
      <p>Issue a cryptographically signed link (<code>/p/:portalToken</code>) tied to any monday.com item. External clients require zero login and zero monday.com seats. As they upload statements or certificates, the real-time verification engine and conversational AI assistant guide them through any missing months (such as <em>"Jul–Sep 2026 missing"</em>) or log audited exception waivers when an account closed early.</p>

      <h2>4. Receive Renamed Structured Packets & Automated monday.com Sync</h2>
      <p>Once 100% of required slots are verified or have a logged exception reason, ClearIntake compiles canonical renamed filenames, SHA-256 integrity hashes, and GraphQL mutations (<code>change_multiple_column_values</code> and <code>create_update</code>) back to your monday.com item (plus JSON webhooks for Polar.sh and Dodo Payments standalone subscribers).</p>

      <h2>5. Reviewer Verification Checklist & Engineering Support</h2>
      <ul>
        <li><strong>What Each Feature Is, What Happens on Use & Why It Matters:</strong> The <em>Checklist Compiler</em> uses included Cloudflare Workers AI (0 monday AI credits) to turn plain-English onboarding rules into zero-<code>eval()</code> JSON slot specs; the <em>Automated Rule Verifier</em> validates contiguous calendar months and PAN/GSTIN/EIN/VAT/IBAN check digits on upload so reviewers never inspect incomplete packets; the <em>Zero-Login Client Portal</em> lets external clients upload or log audited exceptions without consuming monday.com seats.</li>
        <li><strong>Zero-Login Animated Walkthrough:</strong> Visit <a href="/demo-video"><code>/demo-video</code></a> for an instant self-playing 3-step visual demo.</li>
        <li><strong>Direct Reviewer & Customer Support Contact:</strong> <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> (PiStack Engineering).</li>
      </ul>
    </article>`,
  });
}

export function renderPrivacyPage(): string {
  return renderShell({
    title: "Privacy & Workspace Data Isolation Policy — ClearIntake",
    currentPath: "/privacy",
    bodyHtml: `<article class="prose-card">
      <h1>ClearIntake Privacy & Workspace Data Isolation Policy</h1>
      <p>Effective Date: December 12, 2026</p>

      <h2>1. Per-Workspace SQLite Durable Object Isolation</h2>
      <p>Every firm workspace routes directly to its own isolated Cloudflare SQLite Durable Object instance (<code>IntakePortalDO</code>). Templates, portal signing keys, verification audit logs, extracted fields, and chat transcripts are never commingled in a shared multi-tenant table.</p>

      <h2>2. Cryptographic Portal Access & Minimal Data Retention</h2>
      <p>External client portal links (<code>/p/:portalToken</code>) are protected with per-workspace 256-bit HMAC-SHA256 signatures verified via constant-time Web Crypto primitives and expire automatically via Durable Object alarms. Only extracted metadata, SHA-256 content hashes, and short verification previews needed for checklist auditing are stored.</p>

      <h2>3. Stateless Workers AI Processing & Hard Monthly Token Caps</h2>
      <p>When AI checklist compilation or conversational intake guidance runs, prompts execute ephemerally on Cloudflare Workers AI (<code>@cf/meta/llama-3.3-70b-instruct-fp8-fast</code>) within your workspace's hard monthly token cap and are not used to train third-party foundation models.</p>

      <h2>4. Data Subject Rights & Deletion Requests</h2>
      <p>Workspace administrators and external clients may request immediate portal revocation or workspace purge at any time through the Support & Diagnostics Hub at <a href="/support">/support</a> or by emailing <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>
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

      <h2>1. Service Scope & Automated Verification Assistance</h2>
      <p>ClearIntake provides automated document completeness, contiguous month-coverage, Tax ID checksum (PAN, GSTIN, EIN, VAT, IBAN), and entity-consistency verification tools for professional services firms. Final statutory, legal, tax, and KYC sign-off remains the responsibility of the reviewing firm.</p>

      <h2>2. External Client Submissions & Audited Exceptions</h2>
      <p>Firms issuing external portal links authorize their clients to upload onboarding records and log exception explanations through those signed links. Keep portal URLs confidential to the intended recipient.</p>

      <h2>3. Subscriptions, Entitlements & Token Safety Budgets</h2>
      <p>Workspaces operate under a hard monthly AI token cap determined by their active plan tier (Free tier, monday.com Marketplace Monetization MoR, Polar.sh, or Dodo Payments Pro subscriptions). When a workspace reaches its monthly AI token cap, checksum and date-coverage verification continues uninterrupted without overage charges.</p>
    </article>`,
  });
}

export function renderSupportPage(): string {
  return renderShell({
    title: "Support & Operational Diagnostics Hub — ClearIntake",
    currentPath: "/support",
    bodyHtml: `<article class="prose-card">
      <h1>ClearIntake Support & Operational Diagnostics Hub</h1>
      <p>Need assistance configuring monday.com column mappings, GSTIN/EIN/VAT/IBAN checksum rules, or Polar.sh / Dodo / monday MoR entitlements? Reach our engineering support team below.</p>

      <h2>Common Troubleshooting Checks</h2>
      <ul>
        <li><strong>Missing statement month alerts:</strong> Ensure uploaded bank or ad-spend statements include explicit month/year headers or transaction dates covering every month in the required contiguous range, or log an audited exception note in the portal assistant chat.</li>
        <li><strong>monday.com GraphQL live sync vs dry-run receipt:</strong> Configure your <code>MONDAY_API_TOKEN</code> Worker secret (or execute inside an authenticated monday.com board context) to push live mutations; otherwise ClearIntake preserves the exact signed GraphQL mutation payload inside the verified packet receipt.</li>
        <li><strong>AI Token Cap Exhausted:</strong> Check your workspace overview meter at <code>/</code>. Checksum and date-coverage verification never stops when the AI cap is reached.</li>
      </ul>

      <h2>Support Escalation Contact</h2>
      <p>Email: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> · Target B2B Response SLA: Within 1 business day (4 hours for Pro monday.com Marketplace, Polar.sh, and Dodo workspaces).</p>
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
    inlineScript: `
      document.querySelectorAll("[data-intent-source]").forEach((el) => {
        el.addEventListener("click", (event) => {
          event.stopPropagation();
          const source = el.getAttribute("data-intent-source") || "pricing-page";
          const tier = el.getAttribute("data-intent-tier") || "pro";
          try {
            const p = fetch("/api/v1/intent", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "upgrade_click", source, tier }),
              keepalive: true,
            });
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {}
        });
      });
    `,
  });
}

export function renderDemoVideoPage(): string {
  return renderShell({
    title: "3-Step Animated Product Walkthrough — ClearIntake",
    currentPath: "/demo-video",
    bodyHtml: renderDemoVideoBodyHtml(),
  });
}

import mondaySdk from "monday-sdk-js";
import {
  PRO_DELIVERABLES,
  renderProDeliverableCardHtml,
} from "../proDeliverables";

interface CompiledSlot {
  slotId: string;
  title: string;
  description: string;
  documentKind: string;
  monthCoverage?: {
    expectedStartMonth: string;
    expectedEndMonth: string;
    requiredMonths: string[];
  };
  allowedTaxIdTypes?: string[];
  requireEntityNameMatch: boolean;
  requireSignature: boolean;
  minPages: number;
}

interface CompiledTemplate {
  templateId: string;
  name: string;
  sourcePrompt: string;
  compiledBy: string;
  slots: CompiledSlot[];
  columnMappings: Array<{
    fieldKey: string;
    mondayColumnId: string;
    mondayColumnTitle: string;
    mondayColumnType: string;
  }>;
}

interface PortalSummary {
  portalId: string;
  token: string | null;
  portalUrlPath: string | null;
  redacted?: boolean;
  clientName: string;
  clientEntityName: string;
  templateName: string;
  mondayBoardId: string;
  mondayItemId: string;
  status: string;
  completionPercent: number;
  completedSlots: number;
  totalRequiredSlots: number;
  updatedAt: string;
}

interface WorkspaceOverviewPayload {
  workspaceId: string;
  entitlement: {
    planTier: string;
    billingProvider: string;
    monthlyTokenCap: number;
  };
  tokenBudget: {
    totalTokens: number;
    monthlyTokenCap: number;
    remainingTokens: number;
    exhausted: boolean;
  };
  templates: CompiledTemplate[];
  portals: PortalSummary[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function setupAccessibleValidation(): void {
  const announcer = document.createElement("div");
  announcer.setAttribute("aria-live", "polite");
  announcer.className = "visually-hidden";
  document.body.append(announcer);

  const linkError = (el: HTMLElement, shown: boolean) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length > 0) el.setAttribute("aria-describedby", ids.join(" "));
    else el.removeAttribute("aria-describedby");
  };

  const supportsUserInvalid =
    typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("selector(:user-invalid)");

  const dirty = new WeakMap<Element, { interacted: boolean; blurred: boolean }>();

  const syncField = (target: EventTarget | null, fromBlur = false) => {
    if (
      !(target instanceof HTMLInputElement) &&
      !(target instanceof HTMLTextAreaElement) &&
      !(target instanceof HTMLSelectElement)
    ) {
      return;
    }
    let isUserInvalid = false;
    if (supportsUserInvalid) {
      isUserInvalid = target.matches(":user-invalid");
    } else {
      const state = dirty.get(target);
      isUserInvalid = Boolean(state?.interacted && state?.blurred && !target.validity.valid);
      target.classList.toggle("user-invalid-fallback", isUserInvalid);
    }

    target.setAttribute("aria-invalid", isUserInvalid ? "true" : "false");
    linkError(target, isUserInvalid);

    if (isUserInvalid && fromBlur && target.dataset.error) {
      const errNode = document.getElementById(target.dataset.error);
      if (errNode) {
        announcer.textContent = errNode.textContent?.trim() || "";
      }
    }
  };

  document.querySelectorAll("input, select, textarea").forEach((el) => {
    el.setAttribute("aria-invalid", "false");
  });

  document.addEventListener(
    "input",
    (e) => {
      if (e.target instanceof Element) {
        const cur = dirty.get(e.target) || { interacted: false, blurred: false };
        cur.interacted = true;
        dirty.set(e.target, cur);
      }
      syncField(e.target, false);
    },
    true,
  );

  document.addEventListener(
    "blur",
    (e) => {
      if (e.target instanceof Element) {
        const cur = dirty.get(e.target) || { interacted: false, blurred: false };
        cur.blurred = true;
        dirty.set(e.target, cur);
      }
      syncField(e.target, true);
    },
    true,
  );

  document.addEventListener(
    "invalid",
    (e) => {
      if (e.target instanceof Element) {
        dirty.set(e.target, { interacted: true, blurred: true });
      }
      syncField(e.target, false);
    },
    true,
  );
}

function setupDialogLightDismissFallback(): void {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  for (const dialog of Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[closedby="any"]'))) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        dialog.close();
      }
    });
  }
}

function initMondayContext(
  onContext: (ctx: { workspaceId?: string; boardId?: string; itemId?: string; sessionToken?: string }) => void,
): void {
  const badge = document.getElementById("monday-sdk-status");
  const isEmbedded = window.self !== window.top;
  if (!isEmbedded) {
    if (badge) {
      badge.textContent =
        "Standalone Studio active — connect inside monday.com to sync board items automatically";
    }
    return;
  }

  try {
    const monday = mondaySdk();
    const exchangeSession = async (): Promise<string | undefined> => {
      try {
        const res = (await monday.get("sessionToken")) as { data?: string };
        const jwt = typeof res?.data === "string" ? res.data : "";
        if (!jwt) return undefined;
        const authRes = await fetch("/api/v1/session/monday", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionToken: jwt }),
        });
        if (!authRes.ok) return undefined;
        const payload = (await authRes.json()) as { sessionToken?: string };
        return payload.sessionToken;
      } catch {
        return undefined;
      }
    };

    monday.listen("context", (res: { data?: Record<string, unknown> }) => {
      const data = res?.data;
      if (!data) return;
      const account = data.account as { id?: string | number } | undefined;
      const boardId = data.boardId ? String(data.boardId) : undefined;
      const itemId = data.itemId ? String(data.itemId) : undefined;
      const workspaceId = account?.id ? `monday-${account.id}` : undefined;
      if (badge) {
        badge.textContent = `Connected to monday.com Board ${boardId || "active"}${itemId ? ` · Item ${itemId}` : ""}`;
      }
      void exchangeSession().then((sessionToken) => {
        onContext({ workspaceId, boardId, itemId, sessionToken });
      });
    });
  } catch {
    if (badge) {
      badge.textContent = "Standalone Web Studio fallback active (monday.com parent frame handshake unavailable)";
    }
  }
}

async function bootStudio(): Promise<void> {
  setupAccessibleValidation();
  setupDialogLightDismissFallback();

  const studioApp = document.getElementById("studio-app");
  const isBoardView =
    studioApp?.dataset.boardView === "true" ||
    window.location.pathname.startsWith("/board-view") ||
    window.location.pathname.startsWith("/monday-view") ||
    window.self !== window.top;
  let proCtaHref = isBoardView ? "/monday-pricing" : "/pricing";
  let proCheckoutExternal = false;

  const wsInput = document.getElementById("workspace-id") as HTMLInputElement | null;
  const tplNameInput = document.getElementById("template-name") as HTMLInputElement | null;
  const promptInput = document.getElementById("checklist-prompt") as HTMLTextAreaElement | null;
  const compileForm = document.getElementById("compile-form") as HTMLFormElement | null;
  const compileStatus = document.getElementById("compile-status");
  const specPreviewBox = document.getElementById("compiled-spec-preview");

  const portalForm = document.getElementById("create-portal-form") as HTMLFormElement | null;
  const portalTemplateSelect = document.getElementById("portal-template-id") as HTMLSelectElement | null;
  const boardIdInput = document.getElementById("monday-board-id") as HTMLInputElement | null;
  const itemIdInput = document.getElementById("monday-item-id") as HTMLInputElement | null;
  const portalCreatedBanner = document.getElementById("portal-created-banner");
  const portalsTableBody = document.getElementById("portals-tbody");
  const tokenBudgetMeter = document.getElementById("token-budget-summary");

  const specDialog = document.getElementById("spec-dialog") as HTMLDialogElement | null;
  const specDialogBody = document.getElementById("spec-dialog-body");

  let latestTemplates: CompiledTemplate[] = [];
  let reviewerSessionToken: string | null = null;
  const authHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    ...(extra ?? {}),
    ...(reviewerSessionToken ? { "X-Reviewer-Token": reviewerSessionToken } : {}),
  });

  const renderSpecCard = (tpl: CompiledTemplate): string => {
    const slotsHtml = tpl.slots
      .map((s) => {
        const pills: string[] = [];
        if (s.monthCoverage) {
          pills.push(
            `<span class="rule-pill">Contiguous months: ${escapeHtml(s.monthCoverage.expectedStartMonth)} to ${escapeHtml(s.monthCoverage.expectedEndMonth)} (${s.monthCoverage.requiredMonths.length} mo)</span>`,
          );
        }
        if (s.allowedTaxIdTypes && s.allowedTaxIdTypes.length > 0) {
          pills.push(`<span class="rule-pill">Checksum: ${escapeHtml(s.allowedTaxIdTypes.join(" / "))}</span>`);
        }
        if (s.requireEntityNameMatch) {
          pills.push(`<span class="rule-pill">Entity name match required</span>`);
        }
        if (s.requireSignature) {
          pills.push(`<span class="rule-pill">Signature verified</span>`);
        }
        if (s.minPages > 1) {
          pills.push(`<span class="rule-pill">Min ${s.minPages} pages</span>`);
        }
        return `<li class="compiled-slot-item">
          <strong>${escapeHtml(s.title)}</strong>
          <p>${escapeHtml(s.description)}</p>
          <div class="pill-row">${pills.join(" ")}</div>
        </li>`;
      })
      .join("");

    const mappingsHtml = tpl.columnMappings
      .map(
        (m) =>
          `<code>${escapeHtml(m.fieldKey)} → ${escapeHtml(m.mondayColumnId)} (${escapeHtml(m.mondayColumnTitle)})</code>`,
      )
      .join(" ");

    return `<div class="spec-card">
      <div class="spec-card-header">
        <h3>${escapeHtml(tpl.name)}</h3>
        <span class="badge-chip">${tpl.compiledBy === "workers-ai" ? "Checklist Ready" : "Standard Checklist"}</span>
      </div>
      <ol class="compiled-slot-list">${slotsHtml}</ol>
      <div class="mapping-strip"><strong>monday.com Column Sync:</strong> ${mappingsHtml}</div>
    </div>`;
  };

  const refreshWorkspace = async () => {
    const wsId = wsInput?.value.trim() || "ws-clearintake-demo";
    const res = await fetch(`/api/v1/workspace/${encodeURIComponent(wsId)}/overview`, {
      headers: authHeaders(),
    });
    if (!res.ok) return;
    const data = (await res.json()) as WorkspaceOverviewPayload;
    latestTemplates = data.templates;

    if (tokenBudgetMeter) {
      tokenBudgetMeter.textContent = `Plan (${data.entitlement.planTier}): active & ready for client links`;
    }

    if (portalTemplateSelect) {
      const currentVal = portalTemplateSelect.value;
      portalTemplateSelect.innerHTML = data.templates
        .map(
          (t) =>
            `<option value="${escapeHtml(t.templateId)}">${escapeHtml(t.name)} (${t.slots.length} required slots)</option>`,
        )
        .join("");
      if (currentVal && data.templates.some((t) => t.templateId === currentVal)) {
        portalTemplateSelect.value = currentVal;
      }
    }

    if (specPreviewBox && specPreviewBox.innerHTML.trim() === "" && data.templates[0]) {
      specPreviewBox.innerHTML = renderSpecCard(data.templates[0]);
    }

    if (portalsTableBody) {
      if (data.portals.length === 0) {
        portalsTableBody.innerHTML = `<tr>
          <td colspan="5" class="empty-cell">No client intake portals have been issued in this workspace yet — compile a checklist or load a 1-click firm template above, then issue a signed client link to verify uploads without chasing emails.</td>
        </tr>`;
      } else {
        portalsTableBody.innerHTML = data.portals
          .map(
            (p) => `<tr>
              <th scope="row">${escapeHtml(p.clientEntityName)}<div class="muted-sub">Contact: ${escapeHtml(p.clientName)}</div></th>
              <td>${escapeHtml(p.templateName)}</td>
              <td><code>${escapeHtml(p.mondayBoardId)} / ${escapeHtml(p.mondayItemId)}</code></td>
              <td><span class="status-pill status-${escapeHtml(p.status)}">${escapeHtml(p.status.replace(/_/g, " "))} (${p.completedSlots}/${p.totalRequiredSlots} · ${p.completionPercent}%)</span></td>
              <td>
                ${
                  p.portalUrlPath
                    ? `<a class="action-link" href="${escapeHtml(p.portalUrlPath)}" target="_blank" rel="noopener">Open zero-login client portal to inspect or test uploads →</a>`
                    : `<span class="hint">Protected — sign in as workspace reviewer to view link</span>`
                }
              </td>
            </tr>`,
          )
          .join("");
      }
    }
  };

  // Demo preset buttons
  document.querySelectorAll<HTMLButtonElement>("[data-demo-prompt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prompt = btn.dataset.demoPrompt || "";
      const title = btn.dataset.demoName || "";
      const tplId = btn.dataset.demoTemplateId || "";
      if (promptInput) promptInput.value = prompt;
      if (tplNameInput) tplNameInput.value = title;
      if (portalTemplateSelect && tplId) {
        portalTemplateSelect.value = tplId;
      }
      const match = latestTemplates.find((t) => t.templateId === tplId);
      if (match && specPreviewBox) {
        specPreviewBox.innerHTML = renderSpecCard(match);
      }
      if (compileStatus) {
        compileStatus.textContent = `Loaded '${title}' — ${match ? `${match.slots.length} document slots ready.` : "ready to check."} Edit rules below or create a client link in Step 2.`;
      }
      if (specPreviewBox) {
        specPreviewBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  });

  // Inspect active template spec modal
  const inspectSpecBtn = document.getElementById("inspect-spec-btn");
  if (inspectSpecBtn && specDialog && specDialogBody) {
    inspectSpecBtn.addEventListener("click", () => {
      const selectedId = portalTemplateSelect?.value;
      const tpl = latestTemplates.find((t) => t.templateId === selectedId) ?? latestTemplates[0];
      if (tpl) {
        specDialogBody.innerHTML = `<pre class="code-block">${escapeHtml(JSON.stringify(tpl, null, 2))}</pre>`;
        specDialog.showModal();
      }
    });
  }

  if (compileForm) {
    compileForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!compileForm.checkValidity()) {
        const firstInvalid = compileForm.querySelector<HTMLElement>(":invalid");
        firstInvalid?.focus();
        return;
      }
      const submitBtn = compileForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      if (compileStatus) {
        compileStatus.textContent = "Compiling plain-English checklist into document slot rules and checksum validators...";
      }
      try {
        const wsId = wsInput?.value.trim() || "ws-default";
        const res = await fetch("/api/v1/compile-template", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            workspaceId: wsId,
            name: tplNameInput?.value.trim() || undefined,
            prompt: promptInput?.value.trim() || "",
            save: true,
          }),
        });
        const payload = (await res.json()) as {
          ok?: boolean;
          error?: string;
          template?: CompiledTemplate;
        };
        if (!res.ok || !payload.template) {
          if (compileStatus) {
            compileStatus.textContent = `Checklist compilation could not complete: ${payload.error || "Check your checklist text and try again."}`;
          }
          return;
        }
        if (specPreviewBox) {
          specPreviewBox.innerHTML = renderSpecCard(payload.template);
        }
        await refreshWorkspace();
        if (portalTemplateSelect) {
          portalTemplateSelect.value = payload.template.templateId;
        }
        if (compileStatus) {
          compileStatus.textContent = `Compiled and saved '${payload.template.name}' with ${payload.template.slots.length} required document slot(s). Select 'Issue cryptographically signed external client portal link' in Step 2 to share it.`;
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  if (portalForm) {
    portalForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!portalForm.checkValidity()) {
        const firstInvalid = portalForm.querySelector<HTMLElement>(":invalid");
        firstInvalid?.focus();
        return;
      }
      const submitBtn = portalForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      try {
        const wsId = wsInput?.value.trim() || "ws-default";
        const clientEntityName =
          (document.getElementById("client-entity-name") as HTMLInputElement | null)?.value.trim() || "";
        const clientName =
          (document.getElementById("client-contact-name") as HTMLInputElement | null)?.value.trim() || "";
        const clientEmail =
          (document.getElementById("client-contact-email") as HTMLInputElement | null)?.value.trim() || "";

        const res = await fetch("/api/v1/portals", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            workspaceId: wsId,
            templateId: portalTemplateSelect?.value || "tpl_demo_accounting_tax_bank",
            clientEntityName,
            clientName,
            clientEmail,
            mondayBoardId: boardIdInput?.value.trim() || undefined,
            mondayItemId: itemIdInput?.value.trim() || undefined,
          }),
        });
        const payload = (await res.json()) as {
          ok?: boolean;
          error?: string;
          reviewerSessionToken?: string;
          portal?: { portalUrlPath: string; clientEntityName: string; token: string };
        };
        if (payload.reviewerSessionToken) {
          reviewerSessionToken = payload.reviewerSessionToken;
        }
        if (!res.ok || !payload.portal) {
          if (portalCreatedBanner) {
            portalCreatedBanner.innerHTML = `<p class="banner-error">Could not issue client portal link: ${escapeHtml(payload.error || "Verify all required client details.")}</p>`;
          }
          return;
        }
        const fullUrl = `${window.location.origin}${payload.portal.portalUrlPath}`;
        if (portalCreatedBanner) {
          portalCreatedBanner.innerHTML = `<div class="banner-success">
            <strong>Signed external client portal ready for ${escapeHtml(payload.portal.clientEntityName)}:</strong>
            <p>Send this zero-login link to your client so ClearIntake verifies every month, Tax ID checksum, and signature before syncing back to monday.com:</p>
            <div class="portal-link-box">
              <a href="${escapeHtml(payload.portal.portalUrlPath)}" target="_blank" rel="noopener">${escapeHtml(fullUrl)}</a>
            </div>
          </div>${renderProDeliverableCardHtml({
            trigger: "portal_issued",
            badgeLabel: "Client Portal Active",
            headline: "Automate follow-ups & unlimited monday.com sync with ClearIntake Pro",
            summary: `Portal issued for ${payload.portal.clientEntityName}. Upgrade to ClearIntake Pro to scale automated document verification:`,
            deliverables: [...PRO_DELIVERABLES],
            ctaText:
              "Upgrade to ClearIntake Pro — unlock automated client chasing, checksum gates & unlimited monday.com sync",
            ctaHref: proCtaHref,
            headingLevel: 4,
            externalCheckout: !isBoardView && proCheckoutExternal,
            includeWiseOption: !isBoardView,
          })}`;
        }
        const portalsDisc = document.getElementById("portals-list-disclosure") as HTMLDetailsElement | null;
        if (portalsDisc) portalsDisc.open = true;
        await refreshWorkspace();
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  const licensePanel = document.getElementById("license-panel");
  if (!isBoardView && licensePanel && wsInput) {
    const form = document.getElementById("license-form") as HTMLFormElement;
    const input = document.getElementById("license-key") as HTMLInputElement;
    const status = document.getElementById("license-status")!;
    const button = form.querySelector("button")!;
    if (document.getElementById("checkout-success-banner")) {
      licensePanel.hidden = false;
    }
    wsInput.addEventListener("input", () => { status.textContent = ""; });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!wsInput.reportValidity()) return;
      const workspaceId = wsInput.value.trim();
      button.disabled = true;
      status.textContent = "Validating license…";
      try {
        const response = await fetch("/api/v1/billing/activate-license", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId, licenseKey: input.value.trim() }),
        });
        const result = await response.json() as { ok: boolean; error?: string };
        if (!response.ok || !result.ok) {
          status.textContent = result.error || "Could not activate the license.";
          return;
        }
        form.reset();
        status.textContent = `ClearIntake Pro is active for ${workspaceId}.`;
        await refreshWorkspace().catch(() => { status.textContent += " Reload to refresh your plan."; });
      } catch {
        status.textContent = "Could not reach ClearIntake. Please try again.";
      } finally {
        button.disabled = false;
      }
    });
  }

  // Standalone-only conversion UI: ?checkout=success banner, /api/v1/config checkout hydration, Wise B2B modal
  if (!isBoardView) {
    const checkoutBanner = document.getElementById("checkout-success-banner");
    const dismissBannerBtn = document.getElementById("dismiss-checkout-banner");
    if (dismissBannerBtn && checkoutBanner) {
      dismissBannerBtn.addEventListener("click", () => {
        checkoutBanner.remove();
        try {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete("checkout");
          window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
        } catch {
          // Non-fatal history cleanup
        }
      });
    }

    const wiseDialog = document.getElementById("wise-invoice-dialog") as HTMLDialogElement | null;
    const wiseForm = document.getElementById("wise-invoice-form") as HTMLFormElement | null;
    const wiseFeedback = document.getElementById("wise-form-feedback");
    const closeWiseBtn = document.getElementById("close-wise-dialog-btn");
    const wiseSubmitBtn = document.getElementById("wise-submit-btn") as HTMLButtonElement | null;
    const wiseCurrencySelect = document.getElementById("wise-currency") as HTMLSelectElement | null;
    const polarCta = document.getElementById("standalone-polar-checkout-cta") as HTMLAnchorElement | null;

    if (polarCta && !polarCta.hidden && polarCta.hasAttribute("href")) {
      proCtaHref = polarCta.getAttribute("href")!;
      proCheckoutExternal = true;
    }

    const openWiseModal = () => {
      if (!wiseDialog) return;
      if (wiseFeedback) wiseFeedback.innerHTML = "";
      wiseDialog.showModal();
    };

    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      const trigger = event.target.closest<HTMLElement>('[data-open-wise-modal="true"]');
      if (!trigger) return;
      openWiseModal();
    });

    if (closeWiseBtn && wiseDialog) {
      closeWiseBtn.addEventListener("click", () => wiseDialog.close());
    }

    if (wiseForm) {
      wiseForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const emailInput = document.getElementById("wise-email") as HTMLInputElement | null;
        const companyInput = document.getElementById("wise-company") as HTMLInputElement | null;
        const planSelect = document.getElementById("wise-plan") as HTMLSelectElement | null;
        const notesInput = document.getElementById("wise-notes") as HTMLTextAreaElement | null;
        const websiteInput = document.getElementById("wise-website") as HTMLInputElement | null;

        if (!wiseForm.checkValidity()) {
          const firstInvalid = wiseForm.querySelector<HTMLElement>(":invalid");
          firstInvalid?.focus();
          if (wiseFeedback) {
            wiseFeedback.innerHTML =
              '<p class="banner-error" role="alert">Enter a valid work email address and firm or company name.</p>';
          }
          return;
        }

        if (wiseSubmitBtn) wiseSubmitBtn.disabled = true;
        if (wiseFeedback) {
          wiseFeedback.innerHTML = '<p class="hint" role="status">Sending Wise B2B invoice request…</p>';
        }

        try {
          const res = await fetch("/api/v1/lead", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: emailInput?.value.trim() || "",
              company: companyInput?.value.trim() || "",
              plan: planSelect?.value || "pro",
              currency: wiseCurrencySelect?.value || "USD",
              notes: notesInput?.value.trim() || "",
              website: websiteInput?.value || "",
              source: "studio-wise-modal",
            }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            delivered?: boolean;
            nextSteps?: string;
            error?: string;
            mailtoHref?: string;
          };
          if (!res.ok || !data.ok) {
            const fallbackLink = data.mailtoHref
              ? ` <a href="${escapeHtml(data.mailtoHref)}">Open pre-filled email to nitin@pistacks.com</a>`
              : "";
            if (wiseFeedback) {
              wiseFeedback.innerHTML = `<p class="banner-error" role="alert">${escapeHtml(data.error || "Could not submit your invoice request right now.")}${fallbackLink}</p>`;
            }
            return;
          }
          wiseForm.reset();
          if (wiseFeedback) {
            wiseFeedback.innerHTML = `<p class="banner-success" role="status">${escapeHtml(data.nextSteps || "Invoice request sent. Watch your inbox within 1 business day.")}</p>`;
          }
        } catch {
          if (wiseFeedback) {
            wiseFeedback.innerHTML =
              '<p class="banner-error" role="alert">Could not reach ClearIntake. Email nitin@pistacks.com directly for a Wise B2B invoice.</p>';
          }
        } finally {
          if (wiseSubmitBtn) wiseSubmitBtn.disabled = false;
        }
      });
    }

    // Checkout links are server-rendered so hydration cannot bypass the redirect.
    void fetch("/api/v1/config")
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg: { currencies?: string[] } | null) => {
        if (!cfg) return;
        if (wiseCurrencySelect && Array.isArray(cfg.currencies) && cfg.currencies.length > 0) {
          const current = wiseCurrencySelect.value;
          const labels: Record<string, string> = {
            USD: "USD ($)",
            EUR: "EUR (€)",
            GBP: "GBP (£)",
            CAD: "CAD ($)",
          };
          wiseCurrencySelect.innerHTML = cfg.currencies
            .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(labels[c] || c)}</option>`)
            .join("");
          if (cfg.currencies.includes(current)) {
            wiseCurrencySelect.value = current;
          }
        }
      })
      .catch(() => undefined);

    if (new URLSearchParams(window.location.search).get("wise") === "1") {
      openWiseModal();
    }
  }

  // Lazy-loaded Studio Intake Assistant drawer (zero cold-load React cost!)
  const openAdvisorBtn = document.getElementById("open-studio-advisor-btn");
  const advisorDialog = document.getElementById("studio-advisor-dialog") as HTMLDialogElement | null;
  const closeAdvisorBtn = document.getElementById("close-studio-advisor-btn");
  const advisorRoot = document.getElementById("studio-advisor-root");
  let advisorMounted = false;

  if (openAdvisorBtn && advisorDialog && advisorRoot) {
    openAdvisorBtn.addEventListener("click", () => {
      advisorDialog.showModal();
      if (!advisorMounted) {
        advisorMounted = true;
        advisorRoot.innerHTML = '<p class="hint">Loading verification assistant...</p>';
        const mountNow = () => {
          const api = (window as unknown as {
            ClearIntakeChatIsland?: { mount: (el: HTMLElement, cfg: Record<string, unknown>) => void };
          }).ClearIntakeChatIsland;
          api?.mount(advisorRoot, {
            mode: "studio",
            workspaceId: wsInput?.value.trim() || "ws-clearintake-demo",
          });
        };
        if ((window as unknown as { ClearIntakeChatIsland?: unknown }).ClearIntakeChatIsland) {
          mountNow();
        } else {
          const script = document.createElement("script");
          script.src = "/assets/chat-island.js";
          script.async = true;
          script.onload = mountNow;
          script.onerror = () => {
            advisorRoot.innerHTML = '<p class="banner-error">Could not load assistant script.</p>';
            advisorMounted = false;
          };
          document.head.appendChild(script);
        }
      }
    });
  }
  if (closeAdvisorBtn && advisorDialog) {
    closeAdvisorBtn.addEventListener("click", () => advisorDialog.close());
  }

  wsInput?.addEventListener("change", () => {
    void refreshWorkspace();
  });

  initMondayContext((ctx) => {
    if (ctx.sessionToken) reviewerSessionToken = ctx.sessionToken;
    if (ctx.workspaceId && wsInput) wsInput.value = ctx.workspaceId;
    if (ctx.boardId && boardIdInput) boardIdInput.value = ctx.boardId;
    if (ctx.itemId && itemIdInput) itemIdInput.value = ctx.itemId;
    void refreshWorkspace();
  });

  await refreshWorkspace();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void bootStudio();
  });
} else {
  void bootStudio();
}

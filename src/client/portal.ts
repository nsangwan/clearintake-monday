import { pdfText } from "../statementText";
import {
  renderPacketFinalizedProCardHtml,
  renderSlotProDeliverableCardHtml,
} from "../proDeliverables";
import { decodeCsv } from "../csv";

interface CheckFindingDto {
  check: string;
  passed: boolean;
  summary: string;
}

interface PortalUploadDto {
  id: string;
  originalFilename: string;
  renamedFilename: string;
  verificationStatus: string;
  checks: CheckFindingDto[];
  aiInspectionNote?: string;
  createdAt: string;
}

interface PortalSlotStateDto {
  slot: {
    slotId: string;
    title: string;
    description: string;
    monthCoverage?: {
      expectedStartMonth: string;
      expectedEndMonth: string;
      requiredMonths: string[];
    };
    allowedTaxIdTypes?: string[];
    requireEntityNameMatch: boolean;
    requireSignature: boolean;
    minPages: number;
  };
  status: "pending" | "needs_attention" | "verified" | "exception_pending_review" | "exception_logged";
  uploads: PortalUploadDto[];
  aggregatedCoveredMonths: string[];
  missingMonths: string[];
  missingMonthsSummary: string | null;
  exception: { reason: string; reportedBy: string; createdAt: string } | null;
}

interface ChatMessageDto {
  id: string;
  role: "assistant" | "client" | "system";
  content: string;
  createdAt: string;
}

interface PortalSnapshotDto {
  portalId: string;
  token: string;
  clientName: string;
  clientEntityName: string;
  mondayBoardId: string;
  mondayItemId: string;
  status: string;
  completionPercent: number;
  completedSlots: number;
  totalRequiredSlots: number;
  slots: PortalSlotStateDto[];
  consolidatedFields: Record<string, unknown>;
  chatMessages: ChatMessageDto[];
  packet: {
    packetId: string;
    overallResolution: string;
    compiledAt: string;
    consolidatedFields: Record<string, unknown>;
    items: Array<{
      slotTitle: string;
      resolution: string;
      canonicalFilenames: string[];
      exceptionReason?: string;
    }>;
    mondaySync: {
      mode: string;
      boardId: string;
      itemId: string;
      columnValuesUpdated: Record<string, unknown>;
      mutations: unknown[];
    };
  } | null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const isCsv = (file: File) => /\.csv$/i.test(file.name) || file.type === "text/csv";

/**
 * Extracts readable text from plain text, CSV, JSON, or uncompressed PDF text literals
 * right in the browser before posting to the real-time verification API.
 */
async function extractReadableTextFromFile(file: File): Promise<string> {
  if (isCsv(file)) return decodeCsv(await file.arrayBuffer());
  if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
    return await file.text();
  }
  return pdfText(await file.arrayBuffer());
}

function setupImeSafeEnterSubmit(textarea: HTMLTextAreaElement, form: HTMLFormElement): void {
  let lastCompositionEndAt: number | null = null;
  textarea.addEventListener("compositionend", (event) => {
    lastCompositionEndAt = event.timeStamp;
  });
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (lastCompositionEndAt !== null && Math.abs(event.timeStamp - lastCompositionEndAt) < 50) {
        return;
      }
      form.requestSubmit();
    }
  });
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
      if (!inside) dialog.close();
    });
  }
}

function loadChatIslandScript(): Promise<void> {
  if ((window as unknown as { ClearIntakeChatIsland?: unknown }).ClearIntakeChatIsland) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-ci-chat-island="true"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Chat island failed to load")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "/assets/chat-island.js";
    script.async = true;
    script.dataset.ciChatIsland = "true";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Chat island failed to load"));
    document.head.appendChild(script);
  });
}

function bootPortal(): void {
  setupDialogLightDismissFallback();
  const root = document.getElementById("portal-app");
  if (!root) return;
  const token = root.dataset.portalToken || "";
  if (!token) return;
  const entityName = root.dataset.entityName || "";
  const polarCheckoutUrl = root.dataset.polarCheckoutUrl || "";
  const proCtaHref = polarCheckoutUrl || "/checkout/pro";
  const proCheckoutExternal = Boolean(polarCheckoutUrl);

  const progressEl = document.getElementById("portal-progress-bar") as HTMLProgressElement | null;
  const progressLabel = document.getElementById("portal-progress-label");
  const chatLog = document.getElementById("portal-chat-log");
  const chatForm = document.getElementById("portal-chat-form") as HTMLFormElement | null;
  const chatInput = document.getElementById("portal-chat-input") as HTMLTextAreaElement | null;
  const finalizeBtn = document.getElementById("finalize-packet-btn") as HTMLButtonElement | null;
  const finalizeFeedback = document.getElementById("finalize-feedback");
  const packetReceiptBox = document.getElementById("packet-receipt-box");

  const exceptionDialog = document.getElementById("exception-dialog") as HTMLDialogElement | null;
  const exceptionForm = document.getElementById("exception-dialog-form") as HTMLFormElement | null;
  const exceptionSlotInput = document.getElementById("exception-slot-id") as HTMLInputElement | null;
  const exceptionSlotTitle = document.getElementById("exception-slot-title");
  const exceptionReasonInput = document.getElementById("exception-reason") as HTMLTextAreaElement | null;

  if (chatInput && chatForm) {
    setupImeSafeEnterSubmit(chatInput, chatForm);
  }

  const updateLivePortalUi = (portal: PortalSnapshotDto) => {
    if (progressEl) {
      progressEl.value = portal.completionPercent;
    }
    if (progressLabel) {
      progressLabel.textContent = `${portal.completedSlots} of ${portal.totalRequiredSlots} required document slots verified or accounted for (${portal.completionPercent}% ready for packet handoff)`;
    }

    for (const s of portal.slots) {
      const badge = document.getElementById(`slot-badge-${s.slot.slotId}`);
      if (badge) {
        badge.className = `status-pill status-${s.status}`;
        badge.textContent =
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
      }

      const findingsBox = document.getElementById(`slot-findings-${s.slot.slotId}`);
      if (findingsBox) {
        let html = "";
        if (s.missingMonthsSummary) {
          html += `<div class="gap-callout"><strong>Detected across uploads</strong> [${escapeHtml(s.aggregatedCoveredMonths.join(", ") || "none")}]. <strong>Missing</strong> [${escapeHtml(s.missingMonths.join(", "))}]. Upload the missing statements or explain the gap in chat.</div>`;
        }
        if (s.exception) {
          html += `<div class="exception-callout"><strong>Audited Exception Logged:</strong> "${escapeHtml(s.exception.reason)}" (reported by ${escapeHtml(s.exception.reportedBy)})</div>`;
        }
        if (s.uploads.length > 0) {
          html += s.uploads
            .map((u) => {
              const checksList = u.checks
                .filter(c => c.check !== "month_coverage" || c.passed || s.missingMonths.length > 0)
                .map(
                  (c) =>
                    `<li class="${c.passed ? "check-pass" : "check-fail"}">${c.passed ? "✓" : "✕"} <strong>${escapeHtml(c.check.replace(/_/g, " "))}:</strong> ${escapeHtml(c.summary)}</li>`,
                )
                .join("");
              return `<div class="upload-audit-card">
                <div class="upload-audit-head">
                  <span>Uploaded: <code>${escapeHtml(u.originalFilename)}</code> → Packet name: <code>${escapeHtml(u.renamedFilename)}</code></span>
                </div>
                ${u.aiInspectionNote ? `<p class="ai-note">AI summary: ${escapeHtml(u.aiInspectionNote)}</p>` : ""}
                <ul class="checks-list">${checksList}</ul>
              </div>`;
            })
            .join("");
        }
        if (s.uploads.length > 0) {
          const offer = renderSlotProDeliverableCardHtml(s, proCtaHref, {
            externalCheckout: proCheckoutExternal,
          });
          html = s.status === "verified" ? offer + html : html + offer;
        }
        findingsBox.innerHTML = html;
      }
    }

    if (chatLog) {
      chatLog.innerHTML = portal.chatMessages
        .map(
          (m) => `<div class="chat-bubble chat-${escapeHtml(m.role)}">
            <div class="chat-role">${m.role === "assistant" ? "ClearIntake Verification Assistant" : "You (Client)"}</div>
            <div class="chat-body">${escapeHtml(m.content).replace(/\n/g, "<br>")}</div>
          </div>`,
        )
        .join("");
      chatLog.scrollTop = chatLog.scrollHeight;
    }

    if (portal.packet && packetReceiptBox) {
      packetReceiptBox.innerHTML = `<div class="packet-receipt">
        <h3>Verified Structured Packet Compiled (${escapeHtml(portal.packet.packetId)})</h3>
        <p>All renamed documents, automated checksum proofs, and extracted fields have been packaged and prepared for monday.com board <code>${escapeHtml(portal.mondayBoardId)}</code> / item <code>${escapeHtml(portal.mondayItemId)}</code> (${escapeHtml(portal.packet.mondaySync.mode)}).</p>
        <div class="packet-actions">
          <a class="btn-secondary" href="/api/v1/portal/${encodeURIComponent(portal.token)}/packet" target="_blank" rel="noopener">Download verified structured JSON packet & monday.com GraphQL receipt</a>
        </div>
        <pre class="code-block">${escapeHtml(JSON.stringify(portal.packet.consolidatedFields, null, 2))}</pre>
      </div>${renderPacketFinalizedProCardHtml(portal.clientEntityName, proCtaHref, {
        externalCheckout: proCheckoutExternal,
      })}`;
    }
  };

  // Listen for live updates from the streaming React chat island (Confirm & Apply cards)
  window.addEventListener("clearintake:portal-updated", (event) => {
    const custom = event as CustomEvent<PortalSnapshotDto>;
    if (custom.detail && custom.detail.portalId) {
      updateLivePortalUi(custom.detail);
    }
  });

  // Lazy-mount the streaming React Client Document Verification Assistant
  const chatIslandRoot = document.getElementById("portal-chat-island-root");
  if (chatIslandRoot) {
    void loadChatIslandScript()
      .then(() => {
        const api = (window as unknown as {
          ClearIntakeChatIsland?: { mount: (el: HTMLElement, cfg: Record<string, unknown>) => void };
        }).ClearIntakeChatIsland;
        api?.mount(chatIslandRoot, {
          mode: "portal",
          portalToken: token,
          entityName,
        });
      })
      .catch(() => {
        chatIslandRoot.innerHTML =
          '<p class="hint">Interactive assistant unavailable offline — use the upload slots and exception buttons on the left.</p>';
      });
  }

  const MAX_BATCH_FILES = 12;
  const MAX_FILE_BYTES = 524_288;

  const uploadBinaryBatch = async (slotId: string, files: File[]) => {
    const batchBox = document.getElementById(`batch-status-${slotId}`);
    const statusNote = document.getElementById(`upload-status-${slotId}`);
    if (files.length === 0) return;
    const bounded = files.slice(0, MAX_BATCH_FILES);
    if (files.length > MAX_BATCH_FILES && batchBox) {
      batchBox.innerHTML = `<p class="hint">Uploading first ${MAX_BATCH_FILES} files (maximum per batch).</p>`;
    }
    const results: string[] = [];
    for (let i = 0; i < bounded.length; i++) {
      const file = bounded[i]!;
      if (file.size > MAX_FILE_BYTES) {
        results.push(`<div class="ci-batch-item is-err">✕ ${escapeHtml(file.name)}: exceeds 512 KiB size limit.</div>`);
        if (batchBox) batchBox.innerHTML = results.join("");
        continue;
      }
      if (statusNote) {
        statusNote.textContent = `Verifying ${i + 1}/${bounded.length}: ${file.name}...`;
      }
      const fd = new FormData();
      fd.set("slotId", slotId);
      fd.set("file", file, file.name);
      try {
        const res = await fetch(`/api/v1/portal/${encodeURIComponent(token)}/upload`, {
          method: "POST",
          body: fd,
        });
        const payload = (await res.json()) as {
          ok?: boolean;
          error?: string;
          portal?: PortalSnapshotDto;
          uploadedDocument?: PortalUploadDto;
        };
        if (!res.ok || !payload.portal) {
          results.push(
            `<div class="ci-batch-item is-err">✕ ${escapeHtml(file.name)}: ${escapeHtml(payload.error || "Upload failed")}</div>`,
          );
        } else {
          updateLivePortalUi(payload.portal);
          const ok = payload.uploadedDocument?.verificationStatus === "verified";
          results.push(
            `<div class="ci-batch-item ${ok ? "is-ok" : "is-warn"}">${ok ? "✓" : "!"} ${escapeHtml(file.name)} (${ok ? "verified" : "needs attention"})</div>`,
          );
        }
      } catch {
        results.push(`<div class="ci-batch-item is-err">✕ ${escapeHtml(file.name)}: network error.</div>`);
      }
      if (batchBox) batchBox.innerHTML = results.join("");
    }
    if (statusNote) {
      statusNote.textContent = `Processed ${bounded.length} file(s). Review verification checks below.`;
    }
  };

  // Wire multi-file inputs & drag-and-drop zones (synchronously snapshot FileList!)
  document.querySelectorAll<HTMLInputElement>("input[data-slot-file]").forEach((fileInput) => {
    fileInput.addEventListener("change", () => {
      const slotId = fileInput.dataset.slotFile || "";
      const snapshotFiles = Array.from(fileInput.files ?? []);
      fileInput.value = "";
      if (!slotId || snapshotFiles.length === 0) return;
      void uploadBinaryBatch(slotId, snapshotFiles);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-slot-dropzone]").forEach((zone) => {
    const slotId = zone.dataset.slotDropzone || "";
    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      zone.classList.add("is-dragover");
    });
    zone.addEventListener("dragleave", () => {
      zone.classList.remove("is-dragover");
    });
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("is-dragover");
      const snapshotFiles = Array.from(e.dataTransfer?.files ?? []);
      if (slotId && snapshotFiles.length > 0) {
        void uploadBinaryBatch(slotId, snapshotFiles);
      }
    });
  });

  // Wire 1-click sample buttons
  document.querySelectorAll<HTMLButtonElement>("button[data-sample-slot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slotId = btn.dataset.sampleSlot || "";
      const fn = btn.dataset.sampleFilename || "sample.txt";
      const content = btn.dataset.sampleContent || "";
      const fnInput = document.getElementById(`filename-${slotId}`) as HTMLInputElement | null;
      const textInput = document.getElementById(`content-${slotId}`) as HTMLTextAreaElement | null;
      if (fnInput) fnInput.value = fn;
      if (textInput) textInput.value = content;
      const form = document.getElementById(`upload-form-${slotId}`) as HTMLFormElement | null;
      form?.requestSubmit();
    });
  });

  // Wire per-slot manual paste-text upload forms
  document.querySelectorAll<HTMLFormElement>("form[data-slot-upload-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const slotId = form.dataset.slotUploadForm || "";
      const fnInput = document.getElementById(`filename-${slotId}`) as HTMLInputElement | null;
      const textInput = document.getElementById(`content-${slotId}`) as HTMLTextAreaElement | null;
      const statusNote = document.getElementById(`upload-status-${slotId}`);
      const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');

      if (submitBtn) submitBtn.disabled = true;
      if (statusNote) {
        statusNote.textContent = "Running automated Tax ID, month-coverage, COI expiration, signature, and entity checks...";
      }
      try {
        const filename = fnInput?.value.trim() || `${slotId}_upload.txt`;
        const contentText = textInput?.value || "";
        const res = await fetch(`/api/v1/portal/${encodeURIComponent(token)}/upload`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slotId, filename, contentText }),
        });
        const payload = (await res.json()) as {
          ok?: boolean;
          error?: string;
          portal?: PortalSnapshotDto;
          uploadedDocument?: PortalUploadDto;
        };
        if (!res.ok || !payload.portal) {
          if (statusNote) {
            statusNote.textContent = `Verification could not run: ${payload.error || "Check your file text and try again."}`;
          }
          return;
        }
        updateLivePortalUi(payload.portal);
        if (statusNote) {
          statusNote.textContent = payload.uploadedDocument?.verificationStatus === "verified"
            ? "Document verified. Your checks are below."
            : "Review the checks below to see what needs attention.";
          const offer = document.getElementById(`slot-findings-${slotId}`)?.querySelector('[data-pro-trigger="verification_passed"]');
          (offer ?? statusNote).scrollIntoView({ block: "nearest" });
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  });

  // Wire exception dialog triggers
  document.querySelectorAll<HTMLButtonElement>("button[data-open-exception]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slotId = btn.dataset.openException || "";
      const title = btn.dataset.slotTitle || slotId;
      if (exceptionSlotInput) exceptionSlotInput.value = slotId;
      if (exceptionSlotTitle) exceptionSlotTitle.textContent = title;
      if (exceptionReasonInput) exceptionReasonInput.value = "";
      exceptionDialog?.showModal();
    });
  });

  if (exceptionForm && exceptionDialog) {
    exceptionForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const slotId = exceptionSlotInput?.value || "";
      const reason = exceptionReasonInput?.value.trim() || "";
      if (reason.length < 6) return;
      const res = await fetch(`/api/v1/portal/${encodeURIComponent(token)}/exception`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotId, reason }),
      });
      const payload = (await res.json()) as { portal?: PortalSnapshotDto };
      if (res.ok && payload.portal) {
        updateLivePortalUi(payload.portal);
        exceptionDialog.close();
      }
    });
  }

  // Wire interactive AI intake assistant chat
  if (chatForm && chatInput) {
    chatForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const message = chatInput.value.trim();
      if (!message) return;
      const submitBtn = chatForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      chatInput.value = "";
      try {
        const res = await fetch(`/api/v1/portal/${encodeURIComponent(token)}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message }),
        });
        const payload = (await res.json()) as { portal?: PortalSnapshotDto };
        if (res.ok && payload.portal) {
          updateLivePortalUi(payload.portal);
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
        chatInput.focus();
      }
    });
  }

  // Wire Finalize Packet button
  if (finalizeBtn) {
    finalizeBtn.addEventListener("click", async () => {
      finalizeBtn.disabled = true;
      if (finalizeFeedback) {
        finalizeFeedback.textContent =
          "Compiling renamed document packet and preparing monday.com GraphQL column mutations...";
      }
      try {
        const res = await fetch(`/api/v1/portal/${encodeURIComponent(token)}/finalize`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const payload = (await res.json()) as {
          ok?: boolean;
          error?: string;
          portal?: PortalSnapshotDto;
        };
        if (!res.ok || !payload.portal) {
          if (finalizeFeedback) {
            finalizeFeedback.textContent =
              payload.error ||
              "Every required slot must be verified or have a logged exception explanation before finalizing.";
          }
          return;
        }
        updateLivePortalUi(payload.portal);
        if (finalizeFeedback) {
          finalizeFeedback.textContent =
            "Verified packet finalized! Extracted fields and completion summary are synced for your reviewer.";
        }
      } finally {
        finalizeBtn.disabled = false;
      }
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootPortal);
} else {
  bootPortal();
}

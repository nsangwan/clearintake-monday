import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { createAI } from "agents/models/ai-sdk";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  tool,
  type GenerateTextOnFinishCallback,
  type ToolSet,
  type UIMessage,
} from "ai";
import { z } from "zod";
import { generateId, verifyAdvisorTicket, type AdvisorTicketPayload } from "./crypto";
import { buildClientFollowUpEmail } from "./deliverables";
import { projectPortalSnapshot, redactPiiForLlm } from "./pii";
import { PUBLIC_ADVISOR_DEMO_BUDGET_WS } from "./portalDo";
import type { PortalSnapshot } from "./types";

function readOptionalEnvSecret(env: Env, key: string): string | undefined {
  const val: unknown = Reflect.get(env, key);
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

/**
 * Returns non-public signing material for advisor tickets.
 * Fails closed (returns null) if no production secret is configured and the request
 * is not explicitly local/test.
 */
export function getAdvisorTicketSecret(env: Env, requestHostname?: string): string | null {
  const secret =
    readOptionalEnvSecret(env, "ADVISOR_SIGNING_SECRET") ||
    readOptionalEnvSecret(env, "PORTAL_SIGNING_SECRET") ||
    readOptionalEnvSecret(env, "TELEMETRY_HASH_KEY") ||
    readOptionalEnvSecret(env, "MONDAY_SIGNING_SECRET");
  if (secret) return secret;

  const host = (requestHostname ?? "").toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "clearintake.example") {
    return "clearintake-local-dev-only-advisor-key";
  }
  return null;
}

function sanitizeUnknownForPersistence(val: unknown): unknown {
  if (typeof val === "string") return redactPiiForLlm(val);
  if (Array.isArray(val)) return val.map(sanitizeUnknownForPersistence);
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      // Only preserve opaque cryptographic tokens/IDs matching exact grammar
      if (
        (k === "proposalToken" && typeof v === "string" && /^prop1\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/.test(v)) ||
        (k === "proposalId" && typeof v === "string" && /^prp_[0-9a-f]{16}$/.test(v)) ||
        (k === "evidenceUploadId" && typeof v === "string" && /^doc_[0-9a-f]{16}$/.test(v)) ||
        (k === "evidenceHash" && typeof v === "string" && /^[0-9a-f]{64}$/.test(v))
      ) {
        out[k] = v;
      } else {
        out[k] = sanitizeUnknownForPersistence(v);
      }
    }
    return out;
  }
  return val;
}

function createTextFallbackResponse(text: string): Response {
  const stream = createUIMessageStream({
    execute: ({ writer }) => {
      const id = generateId("txt");
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: redactPiiForLlm(text) });
      writer.write({ type: "text-end", id });
    },
  });
  return createUIMessageStreamResponse({ stream });
}

export class IntakeAdvisorAgent extends AIChatAgent<Env> {
  protected override sanitizeMessageForPersistence(message: UIMessage): UIMessage {
    return {
      ...message,
      metadata: message.metadata ? sanitizeUnknownForPersistence(message.metadata) : undefined,
      parts: message.parts.map((part) => {
        if (part.type === "text") {
          return { ...part, text: redactPiiForLlm(part.text) };
        }
        return sanitizeUnknownForPersistence(part) as typeof part;
      }),
    };
  }

  /**
   * Verifies the per-turn ticket AND strictly enforces verified.roomId === this.name
   * (the actual Durable Object room identity). Never falls back to stale KV when an
   * invalid/mismatched ticket is supplied.
   */
  private async resolveVerifiedTicket(options?: OnChatMessageOptions): Promise<AdvisorTicketPayload | null> {
    const body = (options?.body ?? {}) as Record<string, unknown>;
    const bodyTicket = typeof body.advisorTicket === "string" ? body.advisorTicket : undefined;
    const reqHost = typeof body.requestHost === "string" ? body.requestHost : undefined;
    const secret = getAdvisorTicketSecret(this.env, reqHost);
    if (!secret) return null;

    if (bodyTicket) {
      const verified = await verifyAdvisorTicket(bodyTicket, secret);
      if (!verified || verified.roomId !== this.name) {
        return null;
      }
      return verified;
    }

    return null;
  }

  override async onChatMessage(
    onFinish: GenerateTextOnFinishCallback<ToolSet>,
    options?: OnChatMessageOptions,
  ): Promise<Response | undefined> {
    const binding = await this.resolveVerifiedTicket(options);
    if (!binding) {
      return createTextFallbackResponse(
        "Your advisor session has expired or is not authorized for this room. Refresh the page to reconnect.",
      );
    }

    // Authoritative server-side portal validation & snapshot retrieval on EVERY turn
    const portalStub = this.env.INTAKE_PORTAL_DO.getByName(binding.workspaceId);
    let snapshot: PortalSnapshot | null = null;
    if (binding.portalId) {
      const ctxRes = await portalStub.getPortalContextForAdvisor(binding.portalId);
      if (!ctxRes.valid || !ctxRes.snapshot) {
        return createTextFallbackResponse(
          `This portal is no longer active (${ctxRes.reason ?? "revoked or expired"}). Contact your onboarding coordinator for a fresh link.`,
        );
      }
      snapshot = projectPortalSnapshot(
        ctxRes.snapshot,
        binding.audience === "reviewer" ? "reviewer" : "client",
      );
    }

    const isReviewer = binding.audience === "reviewer";
    const budgetWorkspaceId =
      binding.audience === "demo" ? PUBLIC_ADVISOR_DEMO_BUDGET_WS : binding.workspaceId;
    const budgetStub = this.env.INTAKE_PORTAL_DO.getByName(budgetWorkspaceId);

    // Build structured, PII-redacted authoritative system prompt (never raw document text)
    const contextLines: string[] = [];
    if (snapshot) {
      contextLines.push(
        `Client Entity: ${redactPiiForLlm(snapshot.clientEntityName)} (Contact: ${redactPiiForLlm(snapshot.clientName)})`,
        `Checklist: ${redactPiiForLlm(snapshot.template.name)} · Revision: ${snapshot.revision} · Progress: ${snapshot.completedSlots}/${snapshot.totalRequiredSlots} (${snapshot.completionPercent}%)`,
        `Role: ${isReviewer ? "Authenticated Workspace Reviewer" : "External Client"}`,
        "Slots:",
      );
      for (const s of snapshot.slots) {
        const failed = s.latestChecks
          .filter((c) => !c.passed)
          .map((c) => redactPiiForLlm(c.summary))
          .join("; ");
        const gap = s.missingMonthsSummary ? ` | Missing months: ${s.missingMonthsSummary}` : "";
        const exp = s.extracted.expirationDate ? ` | Earliest COI exp: ${s.extracted.expirationDate}` : "";
        const latestUpload = s.uploads[s.uploads.length - 1];
        const uploadRef = latestUpload ? ` | Latest uploadId=${latestUpload.id}` : "";
        contextLines.push(
          `- [${s.slot.slotId}] ${redactPiiForLlm(s.slot.title)} => status=${s.status}${gap}${exp}${uploadRef}${failed ? ` | Failed checks: ${failed}` : ""}`,
        );
      }
    } else {
      contextLines.push(
        `Studio Mode (${binding.audience}).`,
        "Help the user design onboarding checklists (bank statements, PAN/GSTIN/EIN/VAT/IBAN, ACORD 25 COI expiration, signed W-9/MSA) and explain how ClearIntake verifies uploads.",
      );
    }

    const systemPrompt = redactPiiForLlm(
      [
        "You are the ClearIntake Verification Assistant.",
        "Be concise, helpful, and factual. Never invent verified values that are not in the authoritative checklist state below.",
        "Never ask the user to paste SSNs or raw bank account numbers.",
        isReviewer
          ? "As a Reviewer assistant, you may call tools to inspect gaps, propose verification overrides, flag deficiencies, approve waivers, or draft a client follow-up email. Every state mutation requires the human to click Confirm & Apply on the proposal card."
          : "As an External Client assistant, you may inspect checklist gaps, explain why a document failed, or propose a client exception explanation (which requires reviewer approval). You cannot approve waivers or override failed checks.",
        "",
        "Authoritative Checklist Context:",
        ...contextLines,
      ].join("\n"),
    );

    // Reserve AI tokens atomically covering full bounded input + 4-step output ceiling
    const recentMessages = this.messages.slice(-12).map((m) => this.sanitizeMessageForPersistence(m));
    const recentTextLen = recentMessages.reduce(
      (sum, msg) => sum + msg.parts.reduce((s2, p) => s2 + (p.type === "text" ? p.text.length : 64), 0),
      0,
    );
    const perStepOut = binding.audience === "demo" ? 300 : 600;
    const inputEstimate = Math.ceil((systemPrompt.length + recentTextLen) / 4) + 300;
    const maxReserve = inputEstimate + perStepOut * 4;
    const reservation = await budgetStub.reserveAiTokens({
      workspaceId: budgetWorkspaceId,
      maxTokens: maxReserve,
    });

    let settled = false;
    const settleOnce = async (usage: { promptTokens: number; completionTokens: number; totalTokens: number }) => {
      if (settled) return;
      settled = true;
      await budgetStub.settleAiTokens({
        workspaceId: budgetWorkspaceId,
        reservationId: reservation.reservationId,
        usage,
      }).catch(() => {});
    };

    if (!reservation.ok || !this.env.AI) {
      await settleOnce({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
      const fallbackText = snapshot
        ? `Checklist progress for ${snapshot.clientEntityName}: ${snapshot.completedSlots}/${snapshot.totalRequiredSlots} required slots complete (${snapshot.completionPercent}%). ${
            snapshot.slots
              .filter((s) => s.status !== "verified" && s.status !== "exception_logged")
              .map((s) => `${s.slot.title} (${s.missingMonthsSummary ?? s.status.replace(/_/g, " ")})`)
              .join("; ") || "All required slots are ready for finalization."
          }`
        : "ClearIntake Assistant is in read-only mode right now. Use Step 1 to compile a checklist or load a sample template.";
      return createTextFallbackResponse(fallbackText);
    }

    const tools: ToolSet = {
      inspect_checklist_gaps: tool({
        description: "Inspect the authoritative checklist status, missing statement months, failed Tax ID checksums, and COI expiration dates.",
        inputSchema: z.object({}),
        execute: async () => {
          if (!snapshot) {
            return { mode: "studio", message: "No active client portal attached. Create or open a client portal to inspect uploaded slots." };
          }
          return {
            entity: redactPiiForLlm(snapshot.clientEntityName),
            revision: snapshot.revision,
            completionPercent: snapshot.completionPercent,
            completedSlots: snapshot.completedSlots,
            totalRequiredSlots: snapshot.totalRequiredSlots,
            slots: snapshot.slots.map((s) => ({
              slotId: s.slot.slotId,
              title: redactPiiForLlm(s.slot.title),
              status: s.status,
              missingMonthsSummary: s.missingMonthsSummary,
              failedChecks: s.latestChecks.filter((c) => !c.passed).map((c) => redactPiiForLlm(c.summary)),
              latestUploadId: s.uploads[s.uploads.length - 1]?.id ?? null,
            })),
          };
        },
      }),
      propose_log_exception: tool({
        description: isReviewer
          ? "Propose a reviewer-approved waiver on a checklist slot (requires human Confirm & Apply)."
          : "Propose a client exception explanation for an unavailable document or closed account (submitted for reviewer approval after Confirm & Apply).",
        inputSchema: z.object({
          slotId: z.string().min(1),
          reason: z.string().min(6).max(500),
        }),
        execute: async ({ slotId, reason }) => {
          if (!snapshot) return { error: "No active portal attached." };
          const slot = snapshot.slots.find((s) => s.slot.slotId === slotId);
          if (!slot) return { error: `Slot '${slotId}' not found.` };
          const action = isReviewer ? "reviewer_waiver" : "client_exception";
          const proposalId = generateId("prp");
          const cleanReason = redactPiiForLlm(reason.trim());
          const proposalToken = await portalStub.signAdvisorProposal(snapshot.workspaceId, {
            proposalId,
            action,
            workspaceId: snapshot.workspaceId,
            portalId: snapshot.portalId,
            slotId,
            reason: cleanReason,
            expectedRevision: snapshot.revision,
          });
          return {
            proposalType: "action_proposal",
            proposalId,
            action,
            title: isReviewer ? `Approve Waiver: ${redactPiiForLlm(slot.slot.title)}` : `Submit Exception Note: ${redactPiiForLlm(slot.slot.title)}`,
            slotId,
            slotTitle: redactPiiForLlm(slot.slot.title),
            reason: cleanReason,
            expectedRevision: snapshot.revision,
            proposalToken,
          };
        },
      }),
      propose_client_followup: tool({
        description: "Draft a polite, credential-free client follow-up email listing verified items and exact missing or rejected documents.",
        inputSchema: z.object({}),
        execute: async () => {
          if (!snapshot) return { error: "No active portal attached." };
          // P0-04: Never place portal bearer tokens into model context or persisted chat history!
          const emailText = redactPiiForLlm(
            buildClientFollowUpEmail(snapshot, "https://clearintake.pistacks.com", isReviewer ? "reviewer" : "client", {
              includePortalLink: false,
            }),
          );
          return {
            proposalType: "draft_followup",
            title: `Client Follow-Up Email (${redactPiiForLlm(snapshot.clientEntityName)})`,
            emailText,
          };
        },
      }),
    };

    if (isReviewer && snapshot) {
      tools.propose_verify_override = tool({
        description: "Reviewer only: Propose accepting an uploaded document with an audited verification override (e.g., confirming a DBA/abbreviated entity match or manual expiration date).",
        inputSchema: z.object({
          slotId: z.string().min(1),
          reason: z.string().min(6).max(500),
          overrideExpirationDate: z.string().optional(),
        }),
        execute: async ({ slotId, reason, overrideExpirationDate }) => {
          const slot = snapshot!.slots.find((s) => s.slot.slotId === slotId);
          if (!slot) return { error: `Slot '${slotId}' not found.` };
          const latest = slot.uploads[slot.uploads.length - 1];
          if (!latest) return { error: "No uploaded document exists in this slot to override." };
          const proposalId = generateId("prp");
          const cleanReason = redactPiiForLlm(reason.trim());
          const proposalToken = await portalStub.signAdvisorProposal(snapshot!.workspaceId, {
            proposalId,
            action: "verify_override",
            workspaceId: snapshot!.workspaceId,
            portalId: snapshot!.portalId,
            slotId,
            evidenceUploadId: latest.id,
            evidenceHash: latest.contentSha256,
            reason: cleanReason,
            overrideFields: overrideExpirationDate ? { expirationDate: overrideExpirationDate } : undefined,
            expectedRevision: snapshot!.revision,
          });
          return {
            proposalType: "action_proposal",
            proposalId,
            action: "verify_override",
            title: `Verify Override: ${redactPiiForLlm(slot.slot.title)}`,
            slotId,
            slotTitle: redactPiiForLlm(slot.slot.title),
            evidenceFilename: redactPiiForLlm(latest.originalFilename),
            reason: cleanReason,
            expectedRevision: snapshot!.revision,
            proposalToken,
          };
        },
      });

      tools.propose_flag_deficiency = tool({
        description: "Reviewer only: Flag an authoritative deficiency on a slot (e.g. missing signature, expired COI, mismatched entity).",
        inputSchema: z.object({
          slotId: z.string().min(1),
          reason: z.string().min(6).max(500),
        }),
        execute: async ({ slotId, reason }) => {
          const slot = snapshot!.slots.find((s) => s.slot.slotId === slotId);
          if (!slot) return { error: `Slot '${slotId}' not found.` };
          const latest = slot.uploads[slot.uploads.length - 1];
          const proposalId = generateId("prp");
          const cleanReason = redactPiiForLlm(reason.trim());
          const proposalToken = await portalStub.signAdvisorProposal(snapshot!.workspaceId, {
            proposalId,
            action: "flag_deficiency",
            workspaceId: snapshot!.workspaceId,
            portalId: snapshot!.portalId,
            slotId,
            evidenceUploadId: latest?.id,
            evidenceHash: latest?.contentSha256,
            reason: cleanReason,
            expectedRevision: snapshot!.revision,
          });
          return {
            proposalType: "action_proposal",
            proposalId,
            action: "flag_deficiency",
            title: `Flag Deficiency: ${redactPiiForLlm(slot.slot.title)}`,
            slotId,
            slotTitle: redactPiiForLlm(slot.slot.title),
            reason: cleanReason,
            expectedRevision: snapshot!.revision,
            proposalToken,
          };
        },
      });
    }

    try {
      const cfAi = createAI({ binding: this.env.AI });
      const modelId = this.env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

      const result = streamText({
        model: cfAi.languageModel(modelId as Parameters<typeof cfAi.languageModel>[0]),
        system: systemPrompt,
        messages: await convertToModelMessages(recentMessages),
        tools,
        maxOutputTokens: perStepOut,
        stopWhen: stepCountIs(4),
        prepareStep: ({ stepNumber }) => (stepNumber >= 3 ? { activeTools: [] } : {}),
        abortSignal: options?.abortSignal,
        onAbort: async () => {
          await settleOnce({
            promptTokens: inputEstimate,
            completionTokens: 0,
            totalTokens: inputEstimate,
          });
        },
        onError: async () => {
          await settleOnce({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
        },
        onFinish: async (event) => {
          const totalUsage = (event as unknown as { totalUsage?: { inputTokens?: number; outputTokens?: number } }).totalUsage ?? event.usage;
          const promptTokens = Number(totalUsage?.inputTokens ?? 0) || inputEstimate;
          const completionTokens = Number(totalUsage?.outputTokens ?? 0) || Math.ceil((event.text?.length ?? 0) / 4);
          await settleOnce({
            promptTokens,
            completionTokens,
            totalTokens: promptTokens + completionTokens,
          });
          await onFinish(event);
        },
      });

      return result.toUIMessageStreamResponse();
    } catch {
      await settleOnce({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
      return createTextFallbackResponse(
        snapshot
          ? `Checklist status for ${snapshot.clientEntityName}: ${snapshot.completedSlots}/${snapshot.totalRequiredSlots} complete (${snapshot.completionPercent}%). Upload remaining files in the slot cards or ask again in a moment.`
          : "I couldn't reach the language model just now. You can still compile checklists and issue client portals directly in Studio.",
      );
    }
  }
}

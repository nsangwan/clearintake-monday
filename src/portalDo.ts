import { sampleDocuments } from "./evals";
import { DurableObject } from "cloudflare:workers";
import { compileChecklistWithAiOrFallback, type AiRunUsage } from "./compiler";
import {
  generateId,
  generateSigningKeyHex,
  sha256Hex,
  signPortalToken,
  verifyPortalTokenSignature,
} from "./crypto";
import { consolidateVerifiedFields, executeMondaySync } from "./monday";
import { DEMO_TEMPLATES } from "./templates";
import type {
  AiTokenBudgetSnapshot,
  ChatMessageRecord,
  CheckFinding,
  CompiledTemplateSpec,
  ExtractedDocumentFields,
  FlatMetaRecord,
  MondaySyncReceipt,
  PlanTier,
  PortalDocumentRecord,
  PortalExceptionRecord,
  PortalLifecycleStatus,
  PortalSlotState,
  PortalSnapshot,
  SlotStatusValue,
  VerifiedPacket,
  VerifiedPacketItem,
  WorkspaceEntitlementState,
  WorkspaceOverview,
} from "./types";
import {
  buildCanonicalFilename,
  evaluateDocumentAgainstSlot,
  summarizeCoveredMonths,
  verifyMonthCoverage,
} from "./validators";

function readOptionalEnvSecret(env: Env, key: string): string | undefined {
  const val: unknown = Reflect.get(env, key);
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function currentYearMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

interface WorkspaceMetaRow {
  [key: string]: SqlStorageValue;
  workspace_id: string;
  signing_key_hex: string;
  plan_tier: string;
  billing_provider: string;
  billing_subscription_id: string | null;
  monthly_token_cap: number;
  webhook_url: string | null;
  monday_board_id: string | null;
  created_at: string;
  updated_at: string;
}

interface TemplateRow {
  [key: string]: SqlStorageValue;
  id: string;
  workspace_id: string;
  name: string;
  source_prompt: string;
  spec_json: string;
  created_at: string;
  updated_at: string;
}

function passesOtherChecks(doc: PortalDocumentRecord) {
  return doc.checks.every(c => c.check === "month_coverage" || c.passed);
}

interface PortalRow {
  [key: string]: SqlStorageValue;
  id: string;
  workspace_id: string;
  template_id: string;
  token: string;
  client_name: string;
  client_email: string;
  client_entity_name: string;
  monday_board_id: string;
  monday_item_id: string;
  status: string;
  packet_json: string | null;
  monday_sync_json: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

interface PortalDocumentRow {
  [key: string]: SqlStorageValue;
  id: string;
  portal_id: string;
  slot_id: string;
  original_filename: string;
  renamed_filename: string;
  content_preview: string;
  content_sha256: string;
  verification_status: string;
  checks_json: string;
  extracted_json: string;
  ai_inspection_note: string | null;
  created_at: string;
}

interface PortalExceptionRow {
  [key: string]: SqlStorageValue;
  id: string;
  portal_id: string;
  slot_id: string;
  reason: string;
  reported_by: string;
  created_at: string;
}

interface ChatMessageRow {
  [key: string]: SqlStorageValue;
  id: string;
  portal_id: string;
  role: string;
  content: string;
  metadata_json: string | null;
  created_at: string;
}

interface TokenUsageRow {
  [key: string]: SqlStorageValue;
  workspace_id: string;
  year_month: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  request_count: number;
  updated_at: string;
}

export class IntakePortalDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  private initSchema(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS workspace_meta (
        workspace_id TEXT PRIMARY KEY,
        signing_key_hex TEXT NOT NULL,
        plan_tier TEXT NOT NULL DEFAULT 'free',
        billing_provider TEXT NOT NULL DEFAULT 'none',
        billing_subscription_id TEXT,
        monthly_token_cap INTEGER NOT NULL DEFAULT 150000,
        webhook_url TEXT,
        monday_board_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS templates (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        source_prompt TEXT NOT NULL,
        spec_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS portals (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        template_id TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        client_name TEXT NOT NULL,
        client_email TEXT NOT NULL,
        client_entity_name TEXT NOT NULL,
        monday_board_id TEXT NOT NULL,
        monday_item_id TEXT NOT NULL,
        status TEXT NOT NULL,
        packet_json TEXT,
        monday_sync_json TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS portal_documents (
        id TEXT PRIMARY KEY,
        portal_id TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        original_filename TEXT NOT NULL,
        renamed_filename TEXT NOT NULL,
        content_preview TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        checks_json TEXT NOT NULL,
        extracted_json TEXT NOT NULL,
        ai_inspection_note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS portal_exceptions (
        id TEXT PRIMARY KEY,
        portal_id TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        reported_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(portal_id, slot_id)
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        portal_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_token_usage (
        workspace_id TEXT NOT NULL,
        year_month TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        request_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, year_month)
      );
    `);
  }

  private ensureWorkspaceInitialized(workspaceId: string): WorkspaceMetaRow {
    const existing = this.ctx.storage.sql
      .exec<WorkspaceMetaRow>(
        "SELECT * FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
        workspaceId,
      )
      .toArray();
    if (existing.length > 0) {
      const meta = existing[0]!;
      const expiry = this.ctx.storage.kv.get<number>("polarExpiry");
      if (meta.billing_provider === "polar" && expiry && expiry <= Date.now()) {
        meta.plan_tier = "free";
        meta.billing_provider = "none";
        meta.billing_subscription_id = null;
        meta.monthly_token_cap = Number(this.env.DEFAULT_MONTHLY_AI_TOKEN_CAP);
        this.ctx.storage.sql.exec(
          "UPDATE workspace_meta SET plan_tier='free', billing_provider='none', billing_subscription_id=NULL, monthly_token_cap=? WHERE workspace_id=?",
          meta.monthly_token_cap, workspaceId,
        );
        this.ctx.storage.kv.delete("polarExpiry");
      }
      // Also constrain caps persisted by older, unrestricted versions of the public setter.
      meta.monthly_token_cap = Math.min(meta.monthly_token_cap, this.planCeiling(meta));
      return meta;
    }

    const now = new Date().toISOString();
    const defaultCap = Number.parseInt(this.env.DEFAULT_MONTHLY_AI_TOKEN_CAP || "150000", 10) || 150000;
    const signingKeyHex = generateSigningKeyHex(32);

    this.ctx.storage.sql.exec(
      `INSERT INTO workspace_meta (
        workspace_id, signing_key_hex, plan_tier, billing_provider, billing_subscription_id,
        monthly_token_cap, webhook_url, monday_board_id, created_at, updated_at
      ) VALUES (?, ?, 'free', 'none', NULL, ?, NULL, NULL, ?, ?)`,
      workspaceId,
      signingKeyHex,
      defaultCap,
      now,
      now,
    );

    // Seed the 3 built-in 1-click demo templates into this workspace
    for (const tpl of DEMO_TEMPLATES) {
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO templates (id, workspace_id, name, source_prompt, spec_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        tpl.templateId,
        workspaceId,
        tpl.name,
        tpl.sourcePrompt,
        JSON.stringify(tpl),
        now,
        now,
      );
    }

    const created = this.ctx.storage.sql
      .exec<WorkspaceMetaRow>(
        "SELECT * FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
        workspaceId,
      )
      .toArray();
    return created[0]!;
  }

  private readTokenBudget(workspaceId: string, yearMonth = currentYearMonth()): AiTokenBudgetSnapshot {
    const meta = this.ensureWorkspaceInitialized(workspaceId);
    const rows = this.ctx.storage.sql
      .exec<TokenUsageRow>(
        "SELECT * FROM ai_token_usage WHERE workspace_id = ? AND year_month = ? LIMIT 1",
        workspaceId,
        yearMonth,
      )
      .toArray();

    const row = rows[0];
    const promptTokens = row ? Number(row.prompt_tokens) : 0;
    const completionTokens = row ? Number(row.completion_tokens) : 0;
    const totalTokens = row ? Number(row.total_tokens) : 0;
    const requestCount = row ? Number(row.request_count) : 0;
    const cap = Number(meta.monthly_token_cap);
    const remaining = Math.max(0, cap - totalTokens);

    return {
      workspaceId,
      yearMonth,
      promptTokens,
      completionTokens,
      totalTokens,
      monthlyTokenCap: cap,
      remainingTokens: remaining,
      exhausted: totalTokens >= cap,
      requestCount,
    };
  }

  private recordTokenUsage(workspaceId: string, usage: AiRunUsage, yearMonth = currentYearMonth()): AiTokenBudgetSnapshot {
    if (usage.totalTokens <= 0) {
      return this.readTokenBudget(workspaceId, yearMonth);
    }
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `INSERT INTO ai_token_usage (
        workspace_id, year_month, prompt_tokens, completion_tokens, total_tokens, request_count, updated_at
      ) VALUES (?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(workspace_id, year_month) DO UPDATE SET
        prompt_tokens = prompt_tokens + excluded.prompt_tokens,
        completion_tokens = completion_tokens + excluded.completion_tokens,
        total_tokens = total_tokens + excluded.total_tokens,
        request_count = request_count + 1,
        updated_at = excluded.updated_at`,
      workspaceId,
      yearMonth,
      usage.promptTokens,
      usage.completionTokens,
      usage.totalTokens,
      now,
    );
    return this.readTokenBudget(workspaceId, yearMonth);
  }

  private toEntitlementState(meta: WorkspaceMetaRow): WorkspaceEntitlementState {
    return {
      workspaceId: meta.workspace_id,
      planTier: meta.plan_tier as PlanTier,
      billingProvider: meta.billing_provider as WorkspaceEntitlementState["billingProvider"],
      billingSubscriptionId: meta.billing_subscription_id,
      monthlyTokenCap: Number(meta.monthly_token_cap),
      webhookUrl: meta.webhook_url,
      mondayBoardId: meta.monday_board_id,
      updatedAt: meta.updated_at,
    };
  }

  private loadTemplate(workspaceId: string, templateId: string): CompiledTemplateSpec | null {
    this.ensureWorkspaceInitialized(workspaceId);
    const rows = this.ctx.storage.sql
      .exec<TemplateRow>(
        "SELECT * FROM templates WHERE workspace_id = ? AND id = ? LIMIT 1",
        workspaceId,
        templateId,
      )
      .toArray();
    if (rows.length === 0) return null;
    return JSON.parse(rows[0]!.spec_json) as CompiledTemplateSpec;
  }

  private assemblePortalSnapshot(portalRow: PortalRow): PortalSnapshot {
    const template = this.loadTemplate(portalRow.workspace_id, portalRow.template_id) ?? DEMO_TEMPLATES[0]!;

    const docRows = this.ctx.storage.sql
      .exec<PortalDocumentRow>(
        "SELECT * FROM portal_documents WHERE portal_id = ? ORDER BY created_at ASC",
        portalRow.id,
      )
      .toArray();

    const excRows = this.ctx.storage.sql
      .exec<PortalExceptionRow>(
        "SELECT * FROM portal_exceptions WHERE portal_id = ?",
        portalRow.id,
      )
      .toArray();

    const chatRows = this.ctx.storage.sql
      .exec<ChatMessageRow>(
        "SELECT * FROM chat_messages WHERE portal_id = ? ORDER BY created_at ASC",
        portalRow.id,
      )
      .toArray();

    const docsBySlot = new Map<string, PortalDocumentRecord[]>();
    for (const r of docRows) {
      const rec: PortalDocumentRecord = {
        id: r.id,
        portalId: r.portal_id,
        slotId: r.slot_id,
        originalFilename: r.original_filename,
        renamedFilename: r.renamed_filename,
        contentPreview: r.content_preview,
        contentSha256: r.content_sha256,
        verificationStatus: r.verification_status as PortalDocumentRecord["verificationStatus"],
        checks: JSON.parse(r.checks_json) as CheckFinding[],
        extracted: JSON.parse(r.extracted_json) as ExtractedDocumentFields,
        aiInspectionNote: r.ai_inspection_note ?? undefined,
        createdAt: r.created_at,
      };
      const arr = docsBySlot.get(r.slot_id) ?? [];
      arr.push(rec);
      docsBySlot.set(r.slot_id, arr);
    }

    const excBySlot = new Map<string, PortalExceptionRecord>();
    for (const e of excRows) {
      excBySlot.set(e.slot_id, {
        id: e.id,
        portalId: e.portal_id,
        slotId: e.slot_id,
        reason: e.reason,
        reportedBy: e.reported_by,
        createdAt: e.created_at,
      });
    }

    const slots: PortalSlotState[] = template.slots.map((slot) => {
      const uploads = docsBySlot.get(slot.slotId) ?? [];
      const exception = excBySlot.get(slot.slotId) ?? null;

      const monthSet = new Set<string>();
      const mergedExtracted: ExtractedDocumentFields = {};
      for (const u of uploads) {
        if (u.extracted.coveredMonths && passesOtherChecks(u)) {
          for (const m of u.extracted.coveredMonths) monthSet.add(m);
        }
        if (u.extracted.entityName) mergedExtracted.entityName = u.extracted.entityName;
        if (u.extracted.taxId) {
          mergedExtracted.taxId = u.extracted.taxId;
          mergedExtracted.taxIdType = u.extracted.taxIdType;
        }
        if (u.extracted.iban) mergedExtracted.iban = u.extracted.iban;
        if (u.extracted.closingBalance !== undefined) {
          mergedExtracted.closingBalance = u.extracted.closingBalance;
          if (u.extracted.currency) mergedExtracted.currency = u.extracted.currency;
        }
        if (u.extracted.signedDate) mergedExtracted.signedDate = u.extracted.signedDate;
        if (u.extracted.signatoryName) mergedExtracted.signatoryName = u.extracted.signatoryName;
        if (u.extracted.estimatedPages !== undefined) {
          mergedExtracted.estimatedPages = Math.max(
            mergedExtracted.estimatedPages ?? 0,
            u.extracted.estimatedPages,
          );
        }
      }
      const aggregatedCoveredMonths = Array.from(monthSet).sort();
      if (aggregatedCoveredMonths.length > 0) {
        mergedExtracted.coveredMonths = aggregatedCoveredMonths;
      }

      let missingMonths: string[] = [];
      let missingMonthsSummary: string | null = null;
      if (slot.monthCoverage) {
        const cov = verifyMonthCoverage({
          requiredMonths: slot.monthCoverage.requiredMonths,
          coveredMonths: aggregatedCoveredMonths,
        });
        missingMonths = cov.missingMonths;
        missingMonthsSummary = cov.missingSummary;
      }

      const latestUpload = uploads[uploads.length - 1];
      const latestChecks = latestUpload ? latestUpload.checks : [];

      // Determine slot verification status across aggregated uploads or logged exception
      let status: SlotStatusValue = "pending";
      if (exception) {
        status = "exception_logged";
      } else if (uploads.length > 0) {
        const anyDocPassedNonMonthChecks = uploads.some(passesOtherChecks);
        const monthOk = !slot.monthCoverage || missingMonths.length === 0;
        status = anyDocPassedNonMonthChecks && monthOk ? "verified" : "needs_attention";
      }

      return {
        slot,
        status,
        uploads,
        aggregatedCoveredMonths,
        missingMonths,
        missingMonthsSummary,
        exception,
        latestChecks,
        extracted: mergedExtracted,
      };
    });

    const requiredSlots = slots.filter((s) => s.slot.required);
    const completedSlots = requiredSlots.filter(
      (s) => s.status === "verified" || s.status === "exception_logged",
    ).length;
    const totalRequiredSlots = requiredSlots.length;
    const completionPercent =
      totalRequiredSlots === 0 ? 100 : Math.round((completedSlots / totalRequiredSlots) * 100);

    let computedLifecycle = portalRow.status as PortalLifecycleStatus;
    if (computedLifecycle !== "finalized" && computedLifecycle !== "revoked") {
      if (completedSlots === totalRequiredSlots && totalRequiredSlots > 0) {
        computedLifecycle = "ready_to_finalize";
      } else if (docRows.length > 0 || excRows.length > 0) {
        computedLifecycle = "in_progress";
      } else {
        computedLifecycle = "open";
      }
      if (computedLifecycle !== portalRow.status) {
        this.ctx.storage.sql.exec(
          "UPDATE portals SET status = ?, updated_at = ? WHERE id = ?",
          computedLifecycle,
          new Date().toISOString(),
          portalRow.id,
        );
      }
    }

    const consolidatedFields = consolidateVerifiedFields(slots);
    const chatMessages: ChatMessageRecord[] = chatRows.map((c) => ({
      id: c.id,
      portalId: c.portal_id,
      role: c.role as ChatMessageRecord["role"],
      content: c.content,
      metadata: c.metadata_json ? (JSON.parse(c.metadata_json) as FlatMetaRecord) : undefined,
      createdAt: c.created_at,
    }));

    return {
      portalId: portalRow.id,
      workspaceId: portalRow.workspace_id,
      token: portalRow.token,
      portalUrlPath: `/p/${portalRow.token}`,
      clientName: portalRow.client_name,
      clientEmail: portalRow.client_email,
      clientEntityName: portalRow.client_entity_name,
      mondayBoardId: portalRow.monday_board_id,
      mondayItemId: portalRow.monday_item_id,
      status: computedLifecycle,
      completionPercent,
      completedSlots,
      totalRequiredSlots,
      template,
      slots,
      consolidatedFields,
      chatMessages,
      packet: portalRow.packet_json ? (JSON.parse(portalRow.packet_json) as VerifiedPacket) : null,
      mondaySync: portalRow.monday_sync_json
        ? (JSON.parse(portalRow.monday_sync_json) as MondaySyncReceipt)
        : null,
      expiresAt: portalRow.expires_at,
      createdAt: portalRow.created_at,
      updatedAt: portalRow.updated_at,
    };
  }

  private async authenticatePortalToken(token: string): Promise<{
    meta: WorkspaceMetaRow;
    portalRow: PortalRow;
  } | null> {
    const rows = this.ctx.storage.sql
      .exec<PortalRow>("SELECT * FROM portals WHERE token = ? LIMIT 1", token.trim())
      .toArray();
    if (rows.length === 0) return null;
    const portalRow = rows[0]!;
    if (portalRow.status === "revoked") return null;
    if (Date.parse(portalRow.expires_at) < Date.now()) return null;

    const meta = this.ensureWorkspaceInitialized(portalRow.workspace_id);
    const pepper = readOptionalEnvSecret(this.env, "PORTAL_SIGNING_SECRET");
    const verified = await verifyPortalTokenSignature({
      token,
      expectedWorkspaceId: portalRow.workspace_id,
      signingKeyHex: meta.signing_key_hex,
      pepper,
    });
    if (!verified || verified.portalId !== portalRow.id) {
      return null;
    }
    return { meta, portalRow };
  }

  private insertChatMessage(params: {
    portalId: string;
    role: "assistant" | "client" | "system";
    content: string;
    metadata?: FlatMetaRecord;
  }): ChatMessageRecord {
    const id = generateId("msg");
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `INSERT INTO chat_messages (id, portal_id, role, content, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      params.portalId,
      params.role,
      params.content,
      params.metadata ? JSON.stringify(params.metadata) : null,
      now,
    );
    return {
      id,
      portalId: params.portalId,
      role: params.role,
      content: params.content,
      metadata: params.metadata,
      createdAt: now,
    };
  }

  async getWorkspaceOverview(workspaceId: string): Promise<WorkspaceOverview> {
    const meta = this.ensureWorkspaceInitialized(workspaceId);
    const tokenBudget = this.readTokenBudget(workspaceId);

    const tplRows = this.ctx.storage.sql
      .exec<TemplateRow>(
        "SELECT * FROM templates WHERE workspace_id = ? ORDER BY updated_at DESC",
        workspaceId,
      )
      .toArray();
    const templates = tplRows.map((r) => JSON.parse(r.spec_json) as CompiledTemplateSpec);

    const portalRows = this.ctx.storage.sql
      .exec<PortalRow>(
        "SELECT * FROM portals WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 50",
        workspaceId,
      )
      .toArray();

    const portals = portalRows.map((row) => {
      const snap = this.assemblePortalSnapshot(row);
      return {
        portalId: snap.portalId,
        token: snap.token,
        portalUrlPath: snap.portalUrlPath,
        clientName: snap.clientName,
        clientEntityName: snap.clientEntityName,
        templateName: snap.template.name,
        mondayBoardId: snap.mondayBoardId,
        mondayItemId: snap.mondayItemId,
        status: snap.status,
        completionPercent: snap.completionPercent,
        completedSlots: snap.completedSlots,
        totalRequiredSlots: snap.totalRequiredSlots,
        updatedAt: snap.updatedAt,
      };
    });

    return {
      workspaceId,
      entitlement: this.toEntitlementState(meta),
      tokenBudget,
      templates,
      portals,
    };
  }

  async compileAndSaveTemplate(params: {
    workspaceId: string;
    prompt: string;
    name?: string;
    save?: boolean;
    forceDeterministic?: boolean;
  }): Promise<{
    template: CompiledTemplateSpec;
    tokenBudget: AiTokenBudgetSnapshot;
    usedAi: boolean;
  }> {
    this.ensureWorkspaceInitialized(params.workspaceId);
    const budgetBefore = this.readTokenBudget(params.workspaceId);
    const allowAi = !budgetBefore.exhausted && !params.forceDeterministic;

    const compiled = await compileChecklistWithAiOrFallback({
      ai: this.env.AI,
      model: this.env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      allowAi,
      prompt: params.prompt,
      name: params.name,
    });

    const tokenBudget = this.recordTokenUsage(params.workspaceId, compiled.usage);

    if (params.save !== false) {
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO templates (id, workspace_id, name, source_prompt, spec_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        compiled.spec.templateId,
        params.workspaceId,
        compiled.spec.name,
        compiled.spec.sourcePrompt,
        JSON.stringify(compiled.spec),
        compiled.spec.createdAt,
        now,
      );
    }

    return {
      template: compiled.spec,
      tokenBudget,
      usedAi: compiled.usedAi,
    };
  }

  async createPortal(params: {
    workspaceId: string;
    templateId: string;
    clientName: string;
    clientEmail?: string;
    clientEntityName: string;
    mondayBoardId?: string;
    mondayItemId?: string;
    expiresInDays?: number;
  }): Promise<PortalSnapshot> {
    const meta = this.ensureWorkspaceInitialized(params.workspaceId);
    const template = this.loadTemplate(params.workspaceId, params.templateId);
    if (!template) {
      throw new Error(`Template '${params.templateId}' was not found in workspace '${params.workspaceId}'.`);
    }

    const portalId = generateId("ptl");
    const pepper = readOptionalEnvSecret(this.env, "PORTAL_SIGNING_SECRET");
    const token = await signPortalToken({
      workspaceId: params.workspaceId,
      portalId,
      signingKeyHex: meta.signing_key_hex,
      pepper,
    });

    const now = new Date();
    const days = Math.min(90, Math.max(1, params.expiresInDays ?? 14));
    const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
    const nowIso = now.toISOString();

    const clientName = params.clientName.trim() || "External Client";
    const clientEntityName = params.clientEntityName.trim() || clientName;
    const mondayBoardId = params.mondayBoardId?.trim() || meta.monday_board_id || "board_standalone";
    const mondayItemId = params.mondayItemId?.trim() || `item_${portalId.slice(4, 12)}`;

    this.ctx.storage.sql.exec(
      `INSERT INTO portals (
        id, workspace_id, template_id, token, client_name, client_email, client_entity_name,
        monday_board_id, monday_item_id, status, packet_json, monday_sync_json, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, ?, ?)`,
      portalId,
      params.workspaceId,
      template.templateId,
      token,
      clientName,
      params.clientEmail?.trim() || "",
      clientEntityName,
      mondayBoardId,
      mondayItemId,
      expiresAt,
      nowIso,
      nowIso,
    );

    const slotTitles = template.slots.map((s, idx) => `${idx + 1}. ${s.title}`).join("\n");
    this.insertChatMessage({
      portalId,
      role: "assistant",
      content: `Welcome ${clientName}! I am your ClearIntake verification assistant for ${clientEntityName}. No login is needed — drop or paste your documents into the ${template.slots.length} slot(s) on this page and I will verify date coverage, Tax ID checksums, and entity matching immediately:\n${slotTitles}\n\nIf a statement month doesn't exist (for example, an account opened or closed mid-period), just tell me here so I can log an audited exception note for your reviewer.`,
    });

    const existingAlarm = await this.ctx.storage.getAlarm();
    if (existingAlarm === null) {
      await this.ctx.storage.setAlarm(Date.now() + 24 * 3_600_000);
    }

    const row = this.ctx.storage.sql
      .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", portalId)
      .one();
    return this.assemblePortalSnapshot(row);
  }

  async getPortalByToken(token: string): Promise<PortalSnapshot | null> {
    const auth = await this.authenticatePortalToken(token);
    if (!auth) return null;
    return this.assemblePortalSnapshot(auth.portalRow);
  }

  async uploadDocumentByToken(params: {
    token: string;
    slotId: string;
    filename: string;
    contentText: string;
    csvUpload?: boolean;
    fileSha256?: string;
    eligibleRun?: boolean;
    forceDeterministic?: boolean;
  }): Promise<{
    portal: PortalSnapshot;
    uploadedDocument: PortalDocumentRecord;
    ownInput: boolean;
    firstSuccess: boolean;
    assistantMessage: ChatMessageRecord;
  }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      throw new Error("Portal link is invalid, expired, or revoked.");
    }
    const workspaceId = auth.portalRow.workspace_id;
    const template = this.loadTemplate(workspaceId, auth.portalRow.template_id) ?? DEMO_TEMPLATES[0]!;
    if (!template.slots.some(s => s.slotId === params.slotId)) {
      throw new Error(`Document slot '${params.slotId}' does not exist on this checklist.`);
    }

    // Optional concise Workers AI note when budget allows
    let aiInspectionNote: string | undefined;
    const budget = this.readTokenBudget(workspaceId);
    if (!budget.exhausted && !params.forceDeterministic && this.env.AI && params.contentText.trim().length >= 20) {
      try {
        const promptSnippet = params.contentText.slice(0, 1200);
        const sys = "Summarize the uploaded business document in one factual 18-word sentence (document type, issuer, and period). No markdown.";
        const aiRes: unknown = await this.env.AI.run(
          (this.env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast") as keyof AiModels,
          {
            messages: [
              { role: "system", content: sys },
              { role: "user", content: promptSnippet },
            ],
            max_tokens: 60,
            temperature: 0.1,
          } as never,
        );
        if (aiRes && typeof aiRes === "object") {
          const rec = aiRes as Record<string, unknown>;
          if (typeof rec.response === "string" && rec.response.trim()) {
            aiInspectionNote = rec.response.trim();
          }
          const promptTok = Math.ceil((sys.length + promptSnippet.length) / 4);
          const compTok = aiInspectionNote ? Math.ceil(aiInspectionNote.length / 4) : 10;
          this.recordTokenUsage(workspaceId, {
            promptTokens: promptTok,
            completionTokens: compTok,
            totalTokens: promptTok + compTok,
          });
        }
      } catch {
        // Non-fatal: deterministic checks remain authoritative
      }
    }

    const docId = generateId("doc");
    const now = new Date().toISOString();
    const contentSha256 = params.fileSha256 ?? await sha256Hex(params.contentText);
    // Read coverage after the last await so concurrent uploads see prior commits.
    const beforeSnap = this.assemblePortalSnapshot(auth.portalRow);
    const targetSlotState = beforeSnap.slots.find(s => s.slot.slotId === params.slotId)!;
    const evalRes = evaluateDocumentAgainstSlot({
      slot: targetSlotState.slot,
      text: params.contentText,
      expectedEntityName: beforeSnap.clientEntityName,
      csvUpload: params.csvUpload,
      priorSlotCoveredMonths: targetSlotState.aggregatedCoveredMonths,
    });

    const uploadIndex = targetSlotState.uploads.length + 1;
    const renamedFilename = buildCanonicalFilename({
      clientEntityName: beforeSnap.clientEntityName,
      slotId: targetSlotState.slot.slotId,
      originalFilename: params.filename || "document.txt",
      extracted: evalRes.extracted,
      uploadIndex,
    });

    const legibilityFailed = evalRes.checks.some((c) => c.check === "legibility" && !c.passed);
    const verificationStatus: PortalDocumentRecord["verificationStatus"] =
      legibilityFailed
        ? "rejected"
        : evalRes.passedSingleDocChecks
          ? "verified"
          : "needs_attention";

    const contentPreview = params.contentText.trim().slice(0, 320);

    this.ctx.storage.sql.exec(
      `INSERT INTO portal_documents (
        id, portal_id, slot_id, original_filename, renamed_filename, content_preview,
        content_sha256, verification_status, checks_json, extracted_json, ai_inspection_note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      docId,
      auth.portalRow.id,
      targetSlotState.slot.slotId,
      params.filename || "upload.txt",
      renamedFilename,
      contentPreview,
      contentSha256,
      verificationStatus,
      JSON.stringify(evalRes.checks),
      JSON.stringify(evalRes.extracted),
      aiInspectionNote ?? null,
      now,
    );

    this.ctx.storage.sql.exec(
      "UPDATE portals SET updated_at = ? WHERE id = ?",
      now,
      auth.portalRow.id,
    );

    const updatedPortal = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one(),
    );

    const updatedSlot = updatedPortal.slots.find((s) => s.slot.slotId === params.slotId)!;
    const assistantGuidance = this.buildPostUploadAssistantMessage(
      params.filename || "document",
      renamedFilename,
      updatedSlot,
      evalRes.checks,
      updatedPortal,
    );

    const assistantMessage = this.insertChatMessage({
      portalId: auth.portalRow.id,
      role: "assistant",
      content: assistantGuidance,
      metadata: { slotId: params.slotId, documentId: docId, slotStatus: updatedSlot.status },
    });

    const finalPortal = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one(),
    );

    const uploadedDocument: PortalDocumentRecord = {
      id: docId,
      portalId: auth.portalRow.id,
      slotId: targetSlotState.slot.slotId,
      originalFilename: params.filename || "upload.txt",
      renamedFilename,
      contentPreview,
      contentSha256,
      verificationStatus,
      checks: evalRes.checks,
      extracted: evalRes.extracted,
      aiInspectionNote,
      createdAt: now,
    };

    const ownInput = !!params.eligibleRun && !sampleDocuments(finalPortal, [uploadedDocument]);
    let firstSuccess = false;
    if (ownInput && passesOtherChecks(uploadedDocument)) {
      // Count a passing file once per portal, even on concurrent retries.
      // Sample months may help demonstrate the UI but cannot earn a real success.
      const key = JSON.stringify([auth.portalRow.id, params.slotId]);
      const kv = this.ctx.storage.kv;
      const required = targetSlotState.slot.monthCoverage?.requiredMonths;
      let realCoverage = true;
      if (required) {
        const months = new Set(kv.get<string[]>(key) ?? []);
        const detected = evalRes.extracted.coveredMonths ?? [];
        for (const month of required) if (detected.includes(month)) months.add(month);
        kv.put(key, [...months]);
        realCoverage = required.every(m => months.has(m)) && required.some(m => detected.includes(m));
      }
      const successKey = JSON.stringify([auth.portalRow.id, contentSha256]);
      if (verificationStatus === "verified" && realCoverage && !kv.get(successKey) && !kv.get(key + contentSha256)) {
        kv.put(successKey, true);
        firstSuccess = true;
      }
    }
    return {
      ownInput,
      firstSuccess,
      portal: finalPortal,
      uploadedDocument,
      assistantMessage,
    };
  }

  private buildPostUploadAssistantMessage(
    originalFilename: string,
    renamedFilename: string,
    slotState: PortalSlotState,
    checks: CheckFinding[],
    portal: PortalSnapshot,
  ): string {
    const failedChecks = checks.filter((c) => !c.passed);

    if (failedChecks.length === 0 && slotState.status === "verified") {
      const remaining = portal.slots.filter(
        (s) => s.slot.required && s.status !== "verified" && s.status !== "exception_logged",
      );
      if (remaining.length === 0) {
        return `Verified '${originalFilename}' for ${slotState.slot.title} (renamed to '${renamedFilename}'). All ${portal.totalRequiredSlots} required checklist slots are now 100% verified — select 'Finalize verified document packet and sync extracted fields' to complete your submission.`;
      }
      return `Verified '${originalFilename}' for ${slotState.slot.title} (canonical packet name: '${renamedFilename}'). ${remaining.length} slot(s) left to complete: ${remaining.map((r) => r.slot.title).join(", ")}.`;
    }

    const monthFailure = failedChecks.find((c) => c.check === "month_coverage");
    if (monthFailure && slotState.missingMonthsSummary) {
      const nonMonthIssues = failedChecks.filter((c) => c.check !== "month_coverage");
      const extraNote =
        nonMonthIssues.length > 0
          ? ` Also note: ${nonMonthIssues.map((i) => i.summary).join(" ")}`
          : "";
      return `${monthFailure.summary} If the account opened or closed mid-period, explain it here for your reviewer.${extraNote}`;
    }

    const bulletReasons = failedChecks.map((f) => f.summary).join(" ");
    return `I checked '${originalFilename}' for ${slotState.slot.title} and flagged ${failedChecks.length} item(s) needing attention: ${bulletReasons} You can upload a replacement file or explain any special circumstance here in chat to log an exception note.`;
  }

  async logSlotExceptionByToken(params: {
    token: string;
    slotId: string;
    reason: string;
    reportedBy?: string;
  }): Promise<{
    portal: PortalSnapshot;
    exception: PortalExceptionRecord;
    assistantMessage: ChatMessageRecord;
  }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      throw new Error("Portal link is invalid, expired, or revoked.");
    }
    const cleanReason = params.reason.trim();
    if (cleanReason.length < 6) {
      throw new Error("Provide a specific exception explanation (at least 6 characters) so your reviewer has full audit context.");
    }

    const snap = this.assemblePortalSnapshot(auth.portalRow);
    const slotState = snap.slots.find((s) => s.slot.slotId === params.slotId);
    if (!slotState) {
      throw new Error(`Document slot '${params.slotId}' does not exist on this checklist.`);
    }

    const excId = generateId("exc");
    const now = new Date().toISOString();
    const reportedBy = params.reportedBy?.trim() || snap.clientName;

    this.ctx.storage.sql.exec(
      `INSERT INTO portal_exceptions (id, portal_id, slot_id, reason, reported_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(portal_id, slot_id) DO UPDATE SET
         reason = excluded.reason,
         reported_by = excluded.reported_by,
         created_at = excluded.created_at`,
      excId,
      auth.portalRow.id,
      params.slotId,
      cleanReason,
      reportedBy,
      now,
    );

    this.ctx.storage.sql.exec("UPDATE portals SET updated_at = ? WHERE id = ?", now, auth.portalRow.id);

    const updatedSnap = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one(),
    );

    const remaining = updatedSnap.slots.filter(
      (s) => s.slot.required && s.status !== "verified" && s.status !== "exception_logged",
    );
    const msgText =
      remaining.length === 0
        ? `Logged your exception note on '${slotState.slot.title}' ("${cleanReason}") for reviewer sign-off. Every required slot is now accounted for — you can finalize and submit your packet whenever you are ready.`
        : `Logged your exception note on '${slotState.slot.title}' ("${cleanReason}") for your reviewer. ${remaining.length} slot(s) still remain: ${remaining.map((r) => r.slot.title).join(", ")}.`;

    const assistantMessage = this.insertChatMessage({
      portalId: auth.portalRow.id,
      role: "assistant",
      content: msgText,
      metadata: { slotId: params.slotId, exceptionLogged: true },
    });

    const finalPortal = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one(),
    );
    const exception = finalPortal.slots.find((s) => s.slot.slotId === params.slotId)!.exception!;

    return {
      portal: finalPortal,
      exception,
      assistantMessage,
    };
  }

  async chatWithAssistantByToken(params: {
    token: string;
    message: string;
    logExceptionSlotId?: string;
    forceDeterministic?: boolean;
  }): Promise<{
    portal: PortalSnapshot;
    clientMessage: ChatMessageRecord;
    assistantMessage: ChatMessageRecord;
    loggedException?: PortalExceptionRecord;
    tokenBudgetExhausted: boolean;
  }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      throw new Error("Portal link is invalid, expired, or revoked.");
    }
    const cleanMsg = params.message.trim();
    if (!cleanMsg) {
      throw new Error("Enter a question or exception explanation before sending.");
    }

    const clientMessage = this.insertChatMessage({
      portalId: auth.portalRow.id,
      role: "client",
      content: cleanMsg,
    });

    const snap = this.assemblePortalSnapshot(auth.portalRow);

    // Detect explicit or conversational exception waiver intent
    const incompleteSlots = snap.slots.filter(
      (s) => s.status !== "verified" && s.status !== "exception_logged",
    );
    const conversationalExceptionIntent =
      /\b(?:account\s+(?:closed|opened)|closed\s+in\s+[a-z]+|don'?t\s+have|do\s+not\s+have|not\s+applicable|exempt|log\s+an?\s+exception|waive|newly\s+incorporated)\b/i.test(
        cleanMsg,
      );

    let targetExceptionSlotId = params.logExceptionSlotId?.trim();
    if (!targetExceptionSlotId && conversationalExceptionIntent && incompleteSlots.length > 0) {
      const needsAttnMonthSlot = incompleteSlots.find((s) => s.missingMonths.length > 0);
      targetExceptionSlotId = (needsAttnMonthSlot ?? incompleteSlots[0]!).slot.slotId;
    }

    if (targetExceptionSlotId && cleanMsg.length >= 6) {
      const logged = await this.logSlotExceptionByToken({
        token: params.token,
        slotId: targetExceptionSlotId,
        reason: cleanMsg,
        reportedBy: snap.clientName,
      });
      const budget = this.readTokenBudget(snap.workspaceId);
      return {
        portal: logged.portal,
        clientMessage,
        assistantMessage: logged.assistantMessage,
        loggedException: logged.exception,
        tokenBudgetExhausted: budget.exhausted,
      };
    }

    const budgetBefore = this.readTokenBudget(snap.workspaceId);
    let replyText = "";

    if (!budgetBefore.exhausted && !params.forceDeterministic && this.env.AI) {
      const slotContext = snap.slots
        .map((s) => {
          const gap = s.missingMonthsSummary ? ` (${s.missingMonthsSummary})` : "";
          const latestFail = s.latestChecks
            .filter((c) => !c.passed)
            .map((c) => c.summary)
            .join("; ");
          return `- ${s.slot.title} [${s.status}]${gap}${latestFail ? ` — Issues: ${latestFail}` : ""}`;
        })
        .join("\n");

      const systemPrompt = [
        `You are ClearIntake's helpful B2B client onboarding assistant for client entity '${snap.clientEntityName}'.`,
        `Current deterministic checklist state (${snap.completedSlots}/${snap.totalRequiredSlots} slots complete):`,
        slotContext,
        "Reply kindly in 2-3 plain sentences explaining exactly what is verified, what specific months or Tax IDs are still needed, and remind the client they can tell you if a document cannot be provided so you can log an exception note.",
      ].join("\n");

      try {
        const aiRes: unknown = await this.env.AI.run(
          (this.env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast") as keyof AiModels,
          {
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: cleanMsg },
            ],
            max_tokens: 220,
            temperature: 0.2,
          } as never,
        );
        if (aiRes && typeof aiRes === "object") {
          const rec = aiRes as Record<string, unknown>;
          if (typeof rec.response === "string" && rec.response.trim()) {
            replyText = rec.response.trim();
          }
          const pTok = Math.ceil((systemPrompt.length + cleanMsg.length) / 4);
          const cTok = replyText ? Math.ceil(replyText.length / 4) : 20;
          this.recordTokenUsage(snap.workspaceId, {
            promptTokens: pTok,
            completionTokens: cTok,
            totalTokens: pTok + cTok,
          });
        }
      } catch {
        // Fallback to deterministic guidance below
      }
    }

    if (!replyText) {
      replyText = this.buildDeterministicChatReply(snap);
    }

    const assistantMessage = this.insertChatMessage({
      portalId: auth.portalRow.id,
      role: "assistant",
      content: replyText,
    });

    const finalPortal = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one(),
    );
    const budgetAfter = this.readTokenBudget(snap.workspaceId);

    return {
      portal: finalPortal,
      clientMessage,
      assistantMessage,
      tokenBudgetExhausted: budgetAfter.exhausted,
    };
  }

  private buildDeterministicChatReply(snap: PortalSnapshot): string {
    const incomplete = snap.slots.filter(
      (s) => s.slot.required && s.status !== "verified" && s.status !== "exception_logged",
    );
    if (incomplete.length === 0) {
      return `All ${snap.totalRequiredSlots} required document slots for ${snap.clientEntityName} are verified or have an exception note logged. Use the 'Finalize verified document packet and sync extracted fields' button below to send your completed dossier.`;
    }
    const details = incomplete.map((s) => {
      if (s.missingMonthsSummary) {
        const have =
          s.aggregatedCoveredMonths.length > 0
            ? `verified ${summarizeCoveredMonths(s.aggregatedCoveredMonths)}, `
            : "";
        return `${s.slot.title} (${have}${s.missingMonthsSummary})`;
      }
      const failed = s.latestChecks.find((c) => !c.passed);
      return failed ? `${s.slot.title} (${failed.summary})` : `${s.slot.title} (awaiting upload)`;
    });
    return `Here is where your packet for ${snap.clientEntityName} stands (${snap.completedSlots}/${snap.totalRequiredSlots} complete): ${details.join("; ")}. Upload the remaining document(s) into their slot cards, or reply telling me why a document is unavailable (for example, 'account closed in June') so I can log an exception note for your reviewer.`;
  }

  async finalizePortalByToken(params: {
    token: string;
    mondayApiTokenOverride?: string;
  }): Promise<{
    portal: PortalSnapshot;
    packet: VerifiedPacket;
  }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      throw new Error("Portal link is invalid, expired, or revoked.");
    }
    const snap = this.assemblePortalSnapshot(auth.portalRow);
    const blockingSlots = snap.slots.filter(
      (s) => s.slot.required && s.status !== "verified" && s.status !== "exception_logged",
    );
    if (blockingSlots.length > 0) {
      throw new Error(
        `Cannot finalize yet: ${blockingSlots.length} required slot(s) still need verification or an explicit exception reason (${blockingSlots.map((b) => b.slot.title).join(", ")}).`,
      );
    }

    const items: VerifiedPacketItem[] = snap.slots.map((s) => ({
      slotId: s.slot.slotId,
      slotTitle: s.slot.title,
      resolution: s.status === "exception_logged" ? "exception_logged" : "verified",
      canonicalFilenames: s.uploads.map((u) => u.renamedFilename),
      contentHashes: s.uploads.map((u) => u.contentSha256),
      extracted: s.extracted,
      exceptionReason: s.exception?.reason,
    }));

    const hasException = items.some((i) => i.resolution === "exception_logged");
    const mondayToken =
      params.mondayApiTokenOverride?.trim() ||
      readOptionalEnvSecret(this.env, "MONDAY_API_TOKEN");

    const mondaySync = await executeMondaySync({
      mondayApiToken: mondayToken,
      webhookUrl: auth.meta.plan_tier === "free" ? undefined : auth.meta.webhook_url ?? undefined,
      boardId: snap.mondayBoardId,
      itemId: snap.mondayItemId,
      clientName: snap.clientName,
      clientEntityName: snap.clientEntityName,
      template: snap.template,
      slots: snap.slots,
      consolidatedFields: snap.consolidatedFields,
    });

    const now = new Date().toISOString();
    const packet: VerifiedPacket = {
      packetId: generateId("pkt"),
      portalId: snap.portalId,
      workspaceId: snap.workspaceId,
      clientName: snap.clientName,
      clientEntityName: snap.clientEntityName,
      templateName: snap.template.name,
      compiledAt: now,
      overallResolution: hasException ? "verified_with_exceptions" : "verified_complete",
      consolidatedFields: snap.consolidatedFields,
      items,
      mondaySync,
    };

    this.ctx.storage.sql.exec(
      `UPDATE portals SET status = 'finalized', packet_json = ?, monday_sync_json = ?, updated_at = ? WHERE id = ?`,
      JSON.stringify(packet),
      JSON.stringify(mondaySync),
      now,
      snap.portalId,
    );

    this.insertChatMessage({
      portalId: snap.portalId,
      role: "assistant",
      content: `Packet '${packet.packetId}' finalized and structured fields synced to board '${snap.mondayBoardId}' / item '${snap.mondayItemId}'. Thank you — your reviewer now has every renamed file, checksum audit, and extracted field ready.`,
      metadata: { packetId: packet.packetId },
    });

    const finalPortal = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one(),
    );

    return {
      portal: finalPortal,
      packet,
    };
  }

  async syncPolar(workspaceId: string, key: string, active: boolean, expires: number | null, customer?: string) {
    const meta = this.ensureWorkspaceInitialized(workspaceId);
    if (!active && (meta.billing_provider !== "polar" ||
        (meta.billing_subscription_id !== key && meta.billing_subscription_id !== "customer:" + customer))) {
      return this.toEntitlementState(meta);
    }
    const result = await this.updateWorkspaceEntitlement({
      workspaceId, planTier: active ? "pro_polar" : "free",
      billingProvider: active ? "polar" : "none", billingSubscriptionId: active ? key : null,
    });
    if (active && expires) this.ctx.storage.kv.put("polarExpiry", expires);
    return result;
  }

  async updateWorkspaceEntitlement(params: {
    workspaceId: string;
    planTier: PlanTier;
    billingProvider: "none" | "monday_mor" | "polar" | "dodo";
    billingSubscriptionId?: string | null;
    monthlyTokenCap?: number;
    webhookUrl?: string | null;
    mondayBoardId?: string | null;
  }): Promise<WorkspaceEntitlementState> {
    const meta = this.ensureWorkspaceInitialized(params.workspaceId);
    const defaultFreeCap = Number.parseInt(this.env.DEFAULT_MONTHLY_AI_TOKEN_CAP || "150000", 10) || 150000;
    this.ctx.storage.kv.delete("polarExpiry");
    const defaultProCap = Number.parseInt(this.env.PRO_MONTHLY_AI_TOKEN_CAP || "1500000", 10) || 1500000;
    const nextCap =
      params.monthlyTokenCap !== undefined
        ? Math.max(0, Math.floor(params.monthlyTokenCap))
        : params.planTier === "free"
          ? defaultFreeCap
          : defaultProCap;

    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `UPDATE workspace_meta
       SET plan_tier = ?, billing_provider = ?, billing_subscription_id = ?,
           monthly_token_cap = ?, webhook_url = ?, monday_board_id = ?, updated_at = ?
       WHERE workspace_id = ?`,
      params.planTier,
      params.billingProvider,
      params.billingSubscriptionId !== undefined ? params.billingSubscriptionId : meta.billing_subscription_id,
      nextCap,
      params.webhookUrl !== undefined ? params.webhookUrl : meta.webhook_url,
      params.mondayBoardId !== undefined ? params.mondayBoardId : meta.monday_board_id,
      now,
      params.workspaceId,
    );

    const updated = this.ctx.storage.sql
      .exec<WorkspaceMetaRow>(
        "SELECT * FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
        params.workspaceId,
      )
      .one();
    return this.toEntitlementState(updated);
  }

  private planCeiling(meta: WorkspaceMetaRow) {
    return Number(meta.plan_tier === "free" ? this.env.DEFAULT_MONTHLY_AI_TOKEN_CAP : this.env.PRO_MONTHLY_AI_TOKEN_CAP);
  }

  async setMonthlyTokenCap(params: {
    workspaceId: string;
    monthlyTokenCap: number;
    simulatedTokensUsed?: number;
  }): Promise<AiTokenBudgetSnapshot> {
    const meta = this.ensureWorkspaceInitialized(params.workspaceId);
    const now = new Date().toISOString();
    const cap = Math.min(this.planCeiling(meta), Math.max(0, Math.floor(params.monthlyTokenCap)));
    this.ctx.storage.sql.exec(
      "UPDATE workspace_meta SET monthly_token_cap = ?, updated_at = ? WHERE workspace_id = ?",
      cap,
      now,
      params.workspaceId,
    );
    if (params.simulatedTokensUsed !== undefined) {
      const ym = currentYearMonth();
      const used = Math.max(0, Math.floor(params.simulatedTokensUsed));
      this.ctx.storage.sql.exec(
        `INSERT INTO ai_token_usage (workspace_id, year_month, prompt_tokens, completion_tokens, total_tokens, request_count, updated_at)
         VALUES (?, ?, ?, 0, ?, 1, ?)
         ON CONFLICT(workspace_id, year_month) DO UPDATE SET
           prompt_tokens = excluded.prompt_tokens,
           completion_tokens = 0,
           total_tokens = excluded.total_tokens,
           updated_at = excluded.updated_at`,
        params.workspaceId,
        ym,
        used,
        used,
        now,
      );
    }
    return this.readTokenBudget(params.workspaceId);
  }

  override async alarm(): Promise<void> {
    const nowIso = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "UPDATE portals SET status = 'revoked', updated_at = ? WHERE status NOT IN ('finalized', 'revoked') AND expires_at < ?",
      nowIso,
      nowIso,
    );
  }
}

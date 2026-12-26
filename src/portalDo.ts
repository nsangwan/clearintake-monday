import { sampleDocuments } from "./evals";
import { DurableObject } from "cloudflare:workers";
import { compileChecklistWithAiOrFallback, type AiRunUsage } from "./compiler";
import {
  generateId,
  generateSigningKeyHex,
  sha256Hex,
  signPortalToken,
  signProposalToken,
  signReviewerSession,
  verifyPortalTokenSignature,
  verifyProposalToken,
  verifyReviewerSession,
  type ReviewerSessionPayload,
  type SignedProposalPayload,
} from "./crypto";
import { consolidateVerifiedFields, executeMondaySync } from "./monday";
import { buildSafeContentPreview, redactPiiForLlm } from "./pii";
import { DEMO_TEMPLATES } from "./templates";
import type {
  AiTokenBudgetSnapshot,
  ChatMessageRecord,
  CheckFinding,
  CompiledTemplateSpec,
  DecisionType,
  ExtractedDocumentFields,
  FlatMetaRecord,
  HashBasis,
  MondaySyncReceipt,
  MondaySyncStatus,
  PlanTier,
  PortalDecisionRecord,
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
  verifyPolicyExpiration,
} from "./validators";

export const PUBLIC_DEMO_WORKSPACE_ID = "ws-clearintake-demo";
export const PUBLIC_ADVISOR_DEMO_BUDGET_WS = "ws-advisor-public-demo";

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
  owner_claimed: number;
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

function passesOtherChecks(doc: PortalDocumentRecord): boolean {
  return doc.checks.every((c) => c.check === "month_coverage" || c.passed);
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
  revision: number;
  monday_sync_status: string;
  monday_sync_attempt_id: string | null;
  monday_sync_lease_until: string | null;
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
  hash_basis: string;
  page_count_verified: number | null;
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

interface PortalDecisionRow {
  [key: string]: SqlStorageValue;
  id: string;
  portal_id: string;
  slot_id: string;
  decision_type: string;
  actor_role: string;
  actor_name: string;
  reason: string;
  evidence_upload_id: string | null;
  evidence_hash: string | null;
  override_fields_json: string | null;
  active: number;
  created_at: string;
}

interface AuditEventRow {
  [key: string]: SqlStorageValue;
  id: string;
  portal_id: string;
  revision: number;
  event_type: string;
  actor_role: string;
  actor_name: string;
  slot_id: string | null;
  payload_json: string | null;
  idempotency_key: string | null;
  result_json: string | null;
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

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.ctx.storage.sql
      .exec<{ name: string }>(`PRAGMA table_info(${table})`)
      .toArray();
    if (!cols.some((c) => c.name === column)) {
      this.ctx.storage.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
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
        owner_claimed INTEGER NOT NULL DEFAULT 0,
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
        revision INTEGER NOT NULL DEFAULT 1,
        monday_sync_status TEXT NOT NULL DEFAULT 'none',
        monday_sync_attempt_id TEXT,
        monday_sync_lease_until TEXT,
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
        hash_basis TEXT NOT NULL DEFAULT 'extracted_text',
        page_count_verified INTEGER,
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

      CREATE TABLE IF NOT EXISTS portal_decisions (
        id TEXT PRIMARY KEY,
        portal_id TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        decision_type TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        reason TEXT NOT NULL,
        evidence_upload_id TEXT,
        evidence_hash TEXT,
        override_fields_json TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS portal_audit_events (
        id TEXT PRIMARY KEY,
        portal_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        slot_id TEXT,
        payload_json TEXT,
        idempotency_key TEXT,
        result_json TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(portal_id, idempotency_key)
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

      CREATE TABLE IF NOT EXISTS ai_token_reservations (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        year_month TEXT NOT NULL,
        reserved_tokens INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // Idempotent column migrations for existing DO SQLite databases
    const hadOwnerClaimed = this.ctx.storage.sql
      .exec<{ name: string }>("PRAGMA table_info(workspace_meta)")
      .toArray()
      .some((c) => c.name === "owner_claimed");
    if (!hadOwnerClaimed) {
      this.ctx.storage.sql.exec("ALTER TABLE workspace_meta ADD COLUMN owner_claimed INTEGER NOT NULL DEFAULT 1");
      this.ctx.storage.sql.exec(
        "UPDATE workspace_meta SET owner_claimed = 0 WHERE workspace_id = ?",
        PUBLIC_DEMO_WORKSPACE_ID,
      );
    }

    this.ensureColumn("portals", "revision", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("portals", "monday_sync_status", "TEXT NOT NULL DEFAULT 'none'");
    this.ensureColumn("portals", "monday_sync_attempt_id", "TEXT");
    this.ensureColumn("portals", "monday_sync_lease_until", "TEXT");
    this.ensureColumn("portal_documents", "hash_basis", "TEXT NOT NULL DEFAULT 'extracted_text'");
    this.ensureColumn("portal_documents", "page_count_verified", "INTEGER");

    // Migrate legacy portal_exceptions rows once into authoritative portal_decisions
    this.ctx.storage.sql.exec(`
      INSERT OR IGNORE INTO portal_decisions (
        id, portal_id, slot_id, decision_type, actor_role, actor_name, reason, active, created_at
      )
      SELECT e.id, e.portal_id, e.slot_id, 'client_exception', 'client', e.reported_by, e.reason, 1, e.created_at
      FROM portal_exceptions e
      WHERE NOT EXISTS (
        SELECT 1 FROM portal_decisions d WHERE d.portal_id = e.portal_id AND d.slot_id = e.slot_id
      )
    `);
  }

  private ensureDemoTemplatesSeeded(workspaceId: string): void {
    const now = new Date().toISOString();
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
          meta.monthly_token_cap,
          workspaceId,
        );
        this.ctx.storage.kv.delete("polarExpiry");
      }
      meta.monthly_token_cap = Math.min(meta.monthly_token_cap, this.planCeiling(meta));
      // Idempotently seed any newly added built-in demo templates without overwriting user templates
      this.ensureDemoTemplatesSeeded(workspaceId);
      return meta;
    }

    const now = new Date().toISOString();
    const defaultCap = Number.parseInt(this.env.DEFAULT_MONTHLY_AI_TOKEN_CAP || "150000", 10) || 150000;
    const signingKeyHex = generateSigningKeyHex(32);

    this.ctx.storage.sql.exec(
      `INSERT INTO workspace_meta (
        workspace_id, signing_key_hex, plan_tier, billing_provider, billing_subscription_id,
        monthly_token_cap, webhook_url, monday_board_id, owner_claimed, created_at, updated_at
      ) VALUES (?, ?, 'free', 'none', NULL, ?, NULL, NULL, 0, ?, ?)`,
      workspaceId,
      signingKeyHex,
      defaultCap,
      now,
      now,
    );

    this.ensureDemoTemplatesSeeded(workspaceId);

    return this.ctx.storage.sql
      .exec<WorkspaceMetaRow>(
        "SELECT * FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
        workspaceId,
      )
      .one();
  }

  /**
   * Checks if a workspace already exists in SQLite (used to enforce atomic standalone ownership claims).
   */
  async workspaceExists(workspaceId: string): Promise<{ exists: boolean; ownerClaimed: boolean }> {
    const rows = this.ctx.storage.sql
      .exec<{ owner_claimed: number }>(
        "SELECT owner_claimed FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
        workspaceId,
      )
      .toArray();
    if (rows.length === 0) return { exists: false, ownerClaimed: false };
    return { exists: true, ownerClaimed: Number(rows[0]!.owner_claimed) === 1 };
  }

  /**
   * Atomically claims ownership of a brand-new standalone workspace (never monday-*).
   * Rejects any pre-existing non-demo workspace to prevent unauthorized takeover.
   */
  async claimStandaloneWorkspace(params: {
    workspaceId: string;
    actor?: string;
  }): Promise<{ ok: true; sessionToken: string } | { ok: false; error: string }> {
    if (/^monday-/i.test(params.workspaceId)) {
      return { ok: false, error: "monday.com workspaces require verified monday session authentication." };
    }
    const now = new Date().toISOString();
    const defaultCap = Number.parseInt(this.env.DEFAULT_MONTHLY_AI_TOKEN_CAP || "150000", 10) || 150000;

    let signingKeyHex = "";
    let denied = false;
    this.ctx.storage.transactionSync(() => {
      const existing = this.ctx.storage.sql
        .exec<WorkspaceMetaRow>(
          "SELECT * FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
          params.workspaceId,
        )
        .toArray();
      if (existing.length > 0 && params.workspaceId !== PUBLIC_DEMO_WORKSPACE_ID) {
        denied = true;
        return;
      }
      if (existing.length === 0) {
        signingKeyHex = generateSigningKeyHex(32);
        this.ctx.storage.sql.exec(
          `INSERT INTO workspace_meta (
            workspace_id, signing_key_hex, plan_tier, billing_provider, billing_subscription_id,
            monthly_token_cap, webhook_url, monday_board_id, owner_claimed, created_at, updated_at
          ) VALUES (?, ?, 'free', 'none', NULL, ?, NULL, NULL, ?, ?, ?)`,
          params.workspaceId,
          signingKeyHex,
          defaultCap,
          params.workspaceId === PUBLIC_DEMO_WORKSPACE_ID ? 0 : 1,
          now,
          now,
        );
        this.ensureDemoTemplatesSeeded(params.workspaceId);
      } else {
        signingKeyHex = existing[0]!.signing_key_hex;
      }
    });

    if (denied) {
      return { ok: false, error: "This workspace already exists and requires an active reviewer session." };
    }

    const pepper = readOptionalEnvSecret(this.env, "PORTAL_SIGNING_SECRET");
    const sessionToken = await signReviewerSession({
      payload: {
        workspaceId: params.workspaceId,
        actor: params.actor?.trim() || "Workspace Reviewer",
        role: "reviewer",
        source: "standalone",
        exp: Date.now() + 24 * 3_600_000,
      },
      signingKeyHex,
      pepper,
    });
    return { ok: true, sessionToken };
  }

  /**
   * Issues a signed reviewer session for a server-verified monday.com JWT identity.
   */
  async issueMondayReviewerSession(params: {
    workspaceId: string;
    actor: string;
  }): Promise<{ sessionToken: string }> {
    const meta = this.ensureWorkspaceInitialized(params.workspaceId);
    if (Number(meta.owner_claimed) !== 1) {
      this.ctx.storage.sql.exec(
        "UPDATE workspace_meta SET owner_claimed = 1, updated_at = ? WHERE workspace_id = ?",
        new Date().toISOString(),
        params.workspaceId,
      );
    }
    const pepper = readOptionalEnvSecret(this.env, "PORTAL_SIGNING_SECRET");
    const sessionToken = await signReviewerSession({
      payload: {
        workspaceId: params.workspaceId,
        actor: params.actor,
        role: "reviewer",
        source: "monday",
        exp: Date.now() + 24 * 3_600_000,
      },
      signingKeyHex: meta.signing_key_hex,
      pepper,
    });
    return { sessionToken };
  }

  async verifyWorkspaceReviewerSession(
    workspaceId: string,
    sessionToken: string,
  ): Promise<ReviewerSessionPayload | null> {
    const rows = this.ctx.storage.sql
      .exec<WorkspaceMetaRow>(
        "SELECT * FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
        workspaceId,
      )
      .toArray();
    if (rows.length === 0) return null;
    const pepper = readOptionalEnvSecret(this.env, "PORTAL_SIGNING_SECRET");
    return verifyReviewerSession({
      token: sessionToken,
      expectedWorkspaceId: workspaceId,
      signingKeyHex: rows[0]!.signing_key_hex,
      pepper,
    });
  }

  async getWorkspaceSigningMaterial(workspaceId: string): Promise<string> {
    const meta = this.ensureWorkspaceInitialized(workspaceId);
    const pepper = readOptionalEnvSecret(this.env, "PORTAL_SIGNING_SECRET") ?? "";
    return `${meta.signing_key_hex}:${pepper}`;
  }

  /**
   * Centralized atomic AI token budget reservation & settlement used by ALL 4 AI callers.
   */
  private readTokenBudget(workspaceId: string, yearMonth = currentYearMonth()): AiTokenBudgetSnapshot {
    const meta = this.ensureWorkspaceInitialized(workspaceId);
    // Prune stale reservations older than 5 minutes
    const cutoffIso = new Date(Date.now() - 5 * 60_000).toISOString();
    this.ctx.storage.sql.exec(
      "DELETE FROM ai_token_reservations WHERE workspace_id = ? AND created_at < ?",
      workspaceId,
      cutoffIso,
    );

    const rows = this.ctx.storage.sql
      .exec<TokenUsageRow>(
        "SELECT * FROM ai_token_usage WHERE workspace_id = ? AND year_month = ? LIMIT 1",
        workspaceId,
        yearMonth,
      )
      .toArray();

    const reservedRow = this.ctx.storage.sql
      .exec<{ total_reserved: number | null }>(
        "SELECT SUM(reserved_tokens) AS total_reserved FROM ai_token_reservations WHERE workspace_id = ? AND year_month = ?",
        workspaceId,
        yearMonth,
      )
      .one();

    const row = rows[0];
    const promptTokens = row ? Number(row.prompt_tokens) : 0;
    const completionTokens = row ? Number(row.completion_tokens) : 0;
    const totalTokens = row ? Number(row.total_tokens) : 0;
    const reservedTokens = Number(reservedRow.total_reserved ?? 0);
    const requestCount = row ? Number(row.request_count) : 0;
    const cap = Number(meta.monthly_token_cap);
    const remaining = Math.max(0, cap - totalTokens - reservedTokens);

    return {
      workspaceId,
      yearMonth,
      promptTokens,
      completionTokens,
      totalTokens,
      monthlyTokenCap: cap,
      remainingTokens: remaining,
      exhausted: totalTokens + reservedTokens >= cap,
      requestCount,
    };
  }

  async reserveAiTokens(params: {
    workspaceId: string;
    maxTokens: number;
  }): Promise<{ ok: boolean; reservationId: string | null; budget: AiTokenBudgetSnapshot }> {
    const ym = currentYearMonth();
    const reserveAmt = Math.max(1, Math.min(50_000, Math.floor(params.maxTokens)));
    let reservationId: string | null = null;
    let budget!: AiTokenBudgetSnapshot;

    this.ctx.storage.transactionSync(() => {
      budget = this.readTokenBudget(params.workspaceId, ym);
      if (budget.exhausted || budget.remainingTokens < reserveAmt) {
        return;
      }
      reservationId = generateId("res");
      this.ctx.storage.sql.exec(
        `INSERT INTO ai_token_reservations (id, workspace_id, year_month, reserved_tokens, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        reservationId,
        params.workspaceId,
        ym,
        reserveAmt,
        new Date().toISOString(),
      );
      budget = this.readTokenBudget(params.workspaceId, ym);
    });

    return { ok: reservationId !== null, reservationId, budget };
  }

  async settleAiTokens(params: {
    workspaceId: string;
    reservationId: string | null;
    usage: AiRunUsage;
  }): Promise<AiTokenBudgetSnapshot> {
    const ym = currentYearMonth();
    let budget!: AiTokenBudgetSnapshot;
    this.ctx.storage.transactionSync(() => {
      if (params.reservationId) {
        this.ctx.storage.sql.exec(
          "DELETE FROM ai_token_reservations WHERE id = ?",
          params.reservationId,
        );
      }
      if (params.usage.totalTokens > 0) {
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
          params.workspaceId,
          ym,
          params.usage.promptTokens,
          params.usage.completionTokens,
          params.usage.totalTokens,
          now,
        );
      }
      budget = this.readTokenBudget(params.workspaceId, ym);
    });
    return budget;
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

  private loadTemplateReadOnly(workspaceId: string, templateId: string): CompiledTemplateSpec | null {
    const rows = this.ctx.storage.sql
      .exec<TemplateRow>(
        "SELECT * FROM templates WHERE workspace_id = ? AND id = ? LIMIT 1",
        workspaceId,
        templateId,
      )
      .toArray();
    if (rows.length > 0) return JSON.parse(rows[0]!.spec_json) as CompiledTemplateSpec;
    return DEMO_TEMPLATES.find((t) => t.templateId === templateId) ?? null;
  }

  private loadTemplate(workspaceId: string, templateId: string): CompiledTemplateSpec | null {
    this.ensureWorkspaceInitialized(workspaceId);
    return this.loadTemplateReadOnly(workspaceId, templateId);
  }

  /**
   * Pure read-only snapshot assembly (ZERO side-effecting SQLite writes).
   * Applies authoritative reviewer decision precedence, dynamic COI expiration checks,
   * and strict verified-field provenance.
   */
  private assemblePortalSnapshot(portalRow: PortalRow, referenceDateIso?: string): PortalSnapshot {
    const template = this.loadTemplateReadOnly(portalRow.workspace_id, portalRow.template_id) ?? DEMO_TEMPLATES[0]!;
    const refDate = referenceDateIso ?? new Date().toISOString().slice(0, 10);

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

    const decisionRows = this.ctx.storage.sql
      .exec<PortalDecisionRow>(
        "SELECT * FROM portal_decisions WHERE portal_id = ? ORDER BY created_at ASC",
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
        hashBasis: (r.hash_basis as HashBasis) || "extracted_text",
        pageCountVerified: r.page_count_verified,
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

    const decisionsBySlot = new Map<string, PortalDecisionRecord[]>();
    for (const d of decisionRows) {
      const rec: PortalDecisionRecord = {
        id: d.id,
        portalId: d.portal_id,
        slotId: d.slot_id,
        decisionType: d.decision_type as DecisionType,
        actorRole: d.actor_role as "client" | "reviewer",
        actorName: d.actor_name,
        reason: d.reason,
        evidenceUploadId: d.evidence_upload_id ?? undefined,
        evidenceHash: d.evidence_hash ?? undefined,
        overrideFields: d.override_fields_json
          ? (JSON.parse(d.override_fields_json) as PortalDecisionRecord["overrideFields"])
          : undefined,
        active: Number(d.active) === 1,
        createdAt: d.created_at,
      };
      const arr = decisionsBySlot.get(d.slot_id) ?? [];
      arr.push(rec);
      decisionsBySlot.set(d.slot_id, arr);
    }

    const slots: PortalSlotState[] = template.slots.map((slot) => {
      const uploads = docsBySlot.get(slot.slotId) ?? [];
      const legacyException = excBySlot.get(slot.slotId) ?? null;
      const decisions = decisionsBySlot.get(slot.slotId) ?? [];
      const activeDecisions = decisions.filter((d) => d.active);
      const activeDecision = activeDecisions[activeDecisions.length - 1] ?? null;

      // Dynamic COI expiration re-evaluation against current civil date.
      // For single-document slots (COI/tax/agreement), a newer valid renewal supersedes older expired uploads.
      const monthSet = new Set<string>();
      const mergedExtracted: ExtractedDocumentFields = {};
      let anyEligibleUpload = false;
      let latestEligibleUnexpired = false;

      for (const u of uploads) {
        let docEligible = passesOtherChecks(u);
        if (docEligible && (slot.requireUnexpired || slot.documentKind === "insurance_certificate") && u.extracted.policies) {
          const recheck = verifyPolicyExpiration({
            policies: u.extracted.policies,
            requiredCoverageTypes: slot.requiredCoverageTypes,
            referenceDateIso: refDate,
          });
          if (!recheck.passed) {
            docEligible = false;
          }
        }
        const overridden =
          activeDecision?.decisionType === "verify_override" &&
          (!activeDecision.evidenceUploadId || activeDecision.evidenceUploadId === u.id);

        if (docEligible || overridden) {
          anyEligibleUpload = true;
          latestEligibleUnexpired = true;
          if (u.extracted.coveredMonths) {
            for (const m of u.extracted.coveredMonths) monthSet.add(m);
          }
          if (u.extracted.entityName) mergedExtracted.entityName = u.extracted.entityName;
          if (u.extracted.dbaName) mergedExtracted.dbaName = u.extracted.dbaName;
          if (u.extracted.entityMatchGrade) mergedExtracted.entityMatchGrade = u.extracted.entityMatchGrade;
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
          if (u.extracted.expirationDate) mergedExtracted.expirationDate = u.extracted.expirationDate;
          if (u.extracted.coverageLimit !== undefined) mergedExtracted.coverageLimit = u.extracted.coverageLimit;
          if (u.extracted.policies) mergedExtracted.policies = u.extracted.policies;
          if (u.extracted.estimatedPages !== undefined) {
            mergedExtracted.estimatedPages = Math.max(
              mergedExtracted.estimatedPages ?? 0,
              u.extracted.estimatedPages,
            );
          }
        }
      }

      if (activeDecision?.decisionType === "verify_override" && activeDecision.overrideFields) {
        if (activeDecision.overrideFields.entityName) mergedExtracted.entityName = activeDecision.overrideFields.entityName;
        if (activeDecision.overrideFields.expirationDate) mergedExtracted.expirationDate = activeDecision.overrideFields.expirationDate;
        if (activeDecision.overrideFields.taxId) mergedExtracted.taxId = activeDecision.overrideFields.taxId;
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

      // Authoritative slot status precedence (legacy portal_exceptions migrated in initSchema)
      let status: SlotStatusValue = "pending";
      if (activeDecision?.decisionType === "flag_deficiency") {
        status = "needs_attention";
      } else if (activeDecision?.decisionType === "reviewer_waiver") {
        status = "exception_logged";
      } else if (activeDecision?.decisionType === "verify_override") {
        status = "verified";
      } else if (activeDecision?.decisionType === "client_exception") {
        status = "exception_pending_review";
      } else if (uploads.length > 0) {
        const monthOk = !slot.monthCoverage || missingMonths.length === 0;
        status = anyEligibleUpload && latestEligibleUnexpired && monthOk ? "verified" : "needs_attention";
      }

      const exception: PortalExceptionRecord | null =
        activeDecision && (activeDecision.decisionType === "reviewer_waiver" || activeDecision.decisionType === "client_exception")
          ? {
              id: activeDecision.id,
              portalId: activeDecision.portalId,
              slotId: activeDecision.slotId,
              reason: activeDecision.reason,
              reportedBy: activeDecision.actorName,
              createdAt: activeDecision.createdAt,
            }
          : null;

      return {
        slot,
        status,
        uploads,
        aggregatedCoveredMonths,
        missingMonths,
        missingMonthsSummary,
        exception,
        activeDecision,
        decisions,
        latestChecks,
        extracted: status === "verified" ? mergedExtracted : {},
      };
    });

    const requiredSlots = slots.filter((s) => s.slot.required);
    // Strict P0-02 rule: ONLY verified or reviewer-approved exception_logged count toward completion!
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
      } else if (docRows.length > 0 || excRows.length > 0 || decisionRows.length > 0) {
        computedLifecycle = "in_progress";
      } else {
        computedLifecycle = "open";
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
      revision: Number(portalRow.revision ?? 1),
      token: portalRow.token,
      portalUrlPath: `/p/${portalRow.token}`,
      clientName: portalRow.client_name,
      clientEmail: portalRow.client_email,
      clientEntityName: portalRow.client_entity_name,
      mondayBoardId: portalRow.monday_board_id,
      mondayItemId: portalRow.monday_item_id,
      status: computedLifecycle,
      mondaySyncStatus: (portalRow.monday_sync_status as MondaySyncStatus) || "none",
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
    const safeContent = redactPiiForLlm(params.content);
    this.ctx.storage.sql.exec(
      `INSERT INTO chat_messages (id, portal_id, role, content, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      params.portalId,
      params.role,
      safeContent,
      params.metadata ? JSON.stringify(params.metadata) : null,
      now,
    );
    return {
      id,
      portalId: params.portalId,
      role: params.role,
      content: safeContent,
      metadata: params.metadata,
      createdAt: now,
    };
  }

  async getWorkspaceOverview(workspaceId: string, authenticatedReviewer = false): Promise<WorkspaceOverview> {
    // Non-materializing read for unknown workspaces so browsing Studio never blocks claiming a new workspace!
    const existingMeta = this.ctx.storage.sql
      .exec<WorkspaceMetaRow>(
        "SELECT * FROM workspace_meta WHERE workspace_id = ? LIMIT 1",
        workspaceId,
      )
      .toArray();
    if (existingMeta.length === 0 && workspaceId !== PUBLIC_DEMO_WORKSPACE_ID) {
      const defaultCap = Number.parseInt(this.env.DEFAULT_MONTHLY_AI_TOKEN_CAP || "150000", 10) || 150000;
      const now = new Date().toISOString();
      return {
        workspaceId,
        entitlement: {
          workspaceId,
          planTier: "free",
          billingProvider: "none",
          billingSubscriptionId: null,
          monthlyTokenCap: defaultCap,
          webhookUrl: null,
          mondayBoardId: null,
          updatedAt: now,
        },
        tokenBudget: {
          workspaceId,
          yearMonth: currentYearMonth(),
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          monthlyTokenCap: defaultCap,
          remainingTokens: defaultCap,
          exhausted: false,
          requestCount: 0,
        },
        templates: [...DEMO_TEMPLATES],
        portals: [],
      };
    }

    const meta = this.ensureWorkspaceInitialized(workspaceId);
    const tokenBudget = this.readTokenBudget(workspaceId);
    const allowTokens = authenticatedReviewer || workspaceId === PUBLIC_DEMO_WORKSPACE_ID;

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
        token: allowTokens ? snap.token : null,
        portalUrlPath: allowTokens ? snap.portalUrlPath : null,
        ...(allowTokens ? {} : { redacted: true }),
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
    let reservationId: string | null = null;
    let allowAi = false;

    if (!params.forceDeterministic && this.env.AI) {
      const res = await this.reserveAiTokens({ workspaceId: params.workspaceId, maxTokens: 1200 });
      allowAi = res.ok;
      reservationId = res.reservationId;
    }

    let compiled: Awaited<ReturnType<typeof compileChecklistWithAiOrFallback>>;
    try {
      compiled = await compileChecklistWithAiOrFallback({
        ai: this.env.AI,
        model: this.env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        allowAi,
        prompt: params.prompt,
        name: params.name,
      });
    } catch (err) {
      await this.settleAiTokens({
        workspaceId: params.workspaceId,
        reservationId,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      });
      throw err;
    }

    const tokenBudget = await this.settleAiTokens({
      workspaceId: params.workspaceId,
      reservationId,
      usage: compiled.usage,
    });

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
        monday_board_id, monday_item_id, status, revision, monday_sync_status, packet_json, monday_sync_json,
        expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, 'none', NULL, NULL, ?, ?, ?)`,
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
      content: `Welcome ${clientName}! I am your ClearIntake verification assistant for ${clientEntityName}. Drop or select your documents into the ${template.slots.length} slot(s) on this page and I will verify date coverage, Tax ID checksums, COI expiration, and entity matching immediately:\n${slotTitles}\n\nIf a document is unavailable (for example, an account closed mid-period), tell me here so I can log an exception note for reviewer approval.`,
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

  /**
   * Authoritative server-side context read for IntakeAdvisorAgent.
   * Rejects revoked or expired portals immediately on every turn.
   */
  async getPortalContextForAdvisor(portalId: string): Promise<{
    valid: boolean;
    reason?: string;
    snapshot?: PortalSnapshot;
  }> {
    const rows = this.ctx.storage.sql
      .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", portalId)
      .toArray();
    if (rows.length === 0) return { valid: false, reason: "Portal not found." };
    const row = rows[0]!;
    if (row.status === "revoked") return { valid: false, reason: "Portal has been revoked." };
    if (Date.parse(row.expires_at) < Date.now()) return { valid: false, reason: "Portal has expired." };
    return { valid: true, snapshot: this.assemblePortalSnapshot(row) };
  }

  async signAdvisorProposal(
    workspaceId: string,
    payload: Omit<SignedProposalPayload, "exp">,
  ): Promise<string> {
    const secret = await this.getWorkspaceSigningMaterial(workspaceId);
    return signProposalToken(
      {
        ...payload,
        exp: Date.now() + 30 * 60_000, // 30-min proposal validity
      },
      secret,
    );
  }

  async uploadDocumentByToken(params: {
    token: string;
    slotId: string;
    filename: string;
    contentText: string;
    csvUpload?: boolean;
    fileSha256?: string;
    hashBasis?: HashBasis;
    pageCountVerified?: number | null;
    eligibleRun?: boolean;
    forceDeterministic?: boolean;
    idempotencyKey?: string;
    actorRole?: "client" | "reviewer";
    actorName?: string;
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
    // Check scoped idempotency BEFORE invoking Workers AI to prevent duplicate AI spend or cross-op replay
    if (params.idempotencyKey) {
      const existingEvent = this.ctx.storage.sql
        .exec<AuditEventRow>(
          "SELECT * FROM portal_audit_events WHERE portal_id = ? AND idempotency_key = ? LIMIT 1",
          auth.portalRow.id,
          params.idempotencyKey,
        )
        .toArray();
      if (existingEvent.length > 0) {
        if (existingEvent[0]!.event_type !== "document_uploaded") {
          throw new Error("Idempotency key was already used for a different operation.");
        }
        if (existingEvent[0]!.result_json) {
          return JSON.parse(existingEvent[0]!.result_json);
        }
      }
    }
    const workspaceId = auth.portalRow.workspace_id;
    const template = this.loadTemplate(workspaceId, auth.portalRow.template_id) ?? DEMO_TEMPLATES[0]!;
    if (!template.slots.some((s) => s.slotId === params.slotId)) {
      throw new Error(`Document slot '${params.slotId}' does not exist on this checklist.`);
    }

    // Optional concise Workers AI note using centralized reservation + redacted text
    let aiInspectionNote: string | undefined;
    if (!params.forceDeterministic && this.env.AI && params.contentText.trim().length >= 20) {
      const res = await this.reserveAiTokens({ workspaceId, maxTokens: 450 });
      if (res.ok) {
        let usage: AiRunUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
        try {
          const promptSnippet = redactPiiForLlm(params.contentText).slice(0, 1200);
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
              aiInspectionNote = redactPiiForLlm(rec.response.trim());
            }
            const promptTok = Math.ceil((sys.length + promptSnippet.length) / 4);
            const compTok = aiInspectionNote ? Math.ceil(aiInspectionNote.length / 4) : 10;
            usage = { promptTokens: promptTok, completionTokens: compTok, totalTokens: promptTok + compTok };
          }
        } catch {
          // Non-fatal: deterministic checks remain authoritative
        } finally {
          await this.settleAiTokens({ workspaceId, reservationId: res.reservationId, usage });
        }
      }
    }

    const contentSha256 = params.fileSha256 ?? (await sha256Hex(params.contentText));
    const hashBasis: HashBasis = params.hashBasis ?? (params.fileSha256 ? "original_bytes" : "pasted_text");
    const safePreview = buildSafeContentPreview(params.contentText, 320);

    let replayedResult: {
      portal: PortalSnapshot;
      uploadedDocument: PortalDocumentRecord;
      ownInput: boolean;
      firstSuccess: boolean;
      assistantMessage: ChatMessageRecord;
    } | null = null;

    let finalPortal!: PortalSnapshot;
    let uploadedDocument!: PortalDocumentRecord;
    let assistantMessage!: ChatMessageRecord;
    let ownInput = false;
    let firstSuccess = false;

    this.ctx.storage.transactionSync(() => {
      // 1. Scoped idempotency check FIRST
      if (params.idempotencyKey) {
        const existingEvent = this.ctx.storage.sql
          .exec<AuditEventRow>(
            "SELECT * FROM portal_audit_events WHERE portal_id = ? AND idempotency_key = ? LIMIT 1",
            auth.portalRow.id,
            params.idempotencyKey,
          )
          .toArray();
        if (existingEvent.length > 0) {
          if (existingEvent[0]!.event_type !== "document_uploaded") {
            throw new Error("Idempotency key was already used for a different operation.");
          }
          if (existingEvent[0]!.result_json) {
            replayedResult = JSON.parse(existingEvent[0]!.result_json);
            return;
          }
        }
      }

      // 2. Re-read current row and reject finalized/revoked/expired
      const freshRow = this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one();
      if (freshRow.status === "finalized" || freshRow.status === "revoked" || Date.parse(freshRow.expires_at) < Date.now()) {
        throw new Error("Portal is already finalized, revoked, or expired.");
      }

      // 3. Recompute evaluation against current committed state inside transaction
      const beforeSnap = this.assemblePortalSnapshot(freshRow);
      const targetSlotState = beforeSnap.slots.find((s) => s.slot.slotId === params.slotId)!;
      const evalRes = evaluateDocumentAgainstSlot({
        slot: targetSlotState.slot,
        text: params.contentText,
        expectedEntityName: beforeSnap.clientEntityName,
        csvUpload: params.csvUpload,
        priorSlotCoveredMonths: targetSlotState.aggregatedCoveredMonths,
        pageCountVerified: params.pageCountVerified,
      });

      const docId = generateId("doc");
      const now = new Date().toISOString();
      const uploadIndex = targetSlotState.uploads.length + 1;
      const renamedFilename = buildCanonicalFilename({
        clientEntityName: beforeSnap.clientEntityName,
        slotId: targetSlotState.slot.slotId,
        originalFilename: params.filename || "document.txt",
        extracted: evalRes.extracted,
        uploadIndex,
      });

      const legibilityFailed = evalRes.checks.some((c) => c.check === "legibility" && !c.passed);
      const verificationStatus: PortalDocumentRecord["verificationStatus"] = legibilityFailed
        ? "rejected"
        : evalRes.passedSingleDocChecks
          ? "verified"
          : "needs_attention";

      this.ctx.storage.sql.exec(
        `INSERT INTO portal_documents (
          id, portal_id, slot_id, original_filename, renamed_filename, content_preview,
          content_sha256, hash_basis, page_count_verified, verification_status, checks_json, extracted_json, ai_inspection_note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        docId,
        freshRow.id,
        targetSlotState.slot.slotId,
        params.filename || "upload.txt",
        renamedFilename,
        safePreview,
        contentSha256,
        hashBasis,
        params.pageCountVerified ?? null,
        verificationStatus,
        JSON.stringify(evalRes.checks),
        JSON.stringify(evalRes.extracted),
        aiInspectionNote ?? null,
        now,
      );

      // Supersession rules on new upload:
      // - Invalidate evidence-specific verify_override
      // - ONLY clear active flag_deficiency or pending client_exception if the replacement upload PASSES verification!
      // - Always preserve active reviewer_waiver
      this.ctx.storage.sql.exec(
        `UPDATE portal_decisions SET active = 0
         WHERE portal_id = ? AND slot_id = ? AND active = 1 AND decision_type = 'verify_override'`,
        freshRow.id,
        params.slotId,
      );
      if (verificationStatus === "verified") {
        this.ctx.storage.sql.exec(
          `UPDATE portal_decisions SET active = 0
           WHERE portal_id = ? AND slot_id = ? AND active = 1 AND decision_type IN ('client_exception', 'flag_deficiency')`,
          freshRow.id,
          params.slotId,
        );
      }

      const nextRevision = Number(freshRow.revision ?? 1) + 1;
      this.ctx.storage.sql.exec(
        "UPDATE portals SET revision = ?, updated_at = ? WHERE id = ?",
        nextRevision,
        now,
        freshRow.id,
      );

      const updatedPortal = this.assemblePortalSnapshot(
        this.ctx.storage.sql
          .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", freshRow.id)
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

      assistantMessage = this.insertChatMessage({
        portalId: freshRow.id,
        role: "assistant",
        content: assistantGuidance,
        metadata: { slotId: params.slotId, documentId: docId, slotStatus: updatedSlot.status },
      });

      finalPortal = this.assemblePortalSnapshot(
        this.ctx.storage.sql
          .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", freshRow.id)
          .one(),
      );

      uploadedDocument = {
        id: docId,
        portalId: freshRow.id,
        slotId: targetSlotState.slot.slotId,
        originalFilename: params.filename || "upload.txt",
        renamedFilename,
        contentPreview: safePreview,
        contentSha256,
        hashBasis,
        pageCountVerified: params.pageCountVerified ?? null,
        verificationStatus,
        checks: evalRes.checks,
        extracted: evalRes.extracted,
        aiInspectionNote,
        createdAt: now,
      };

      ownInput = !!params.eligibleRun && !sampleDocuments(finalPortal, [uploadedDocument]);
      if (ownInput && passesOtherChecks(uploadedDocument)) {
        const key = JSON.stringify([freshRow.id, params.slotId]);
        const kv = this.ctx.storage.kv;
        const required = targetSlotState.slot.monthCoverage?.requiredMonths;
        let realCoverage = true;
        if (required) {
          const months = new Set(kv.get<string[]>(key) ?? []);
          const detected = evalRes.extracted.coveredMonths ?? [];
          for (const month of required) if (detected.includes(month)) months.add(month);
          kv.put(key, [...months]);
          realCoverage = required.every((m) => months.has(m)) && required.some((m) => detected.includes(m));
        }
        const successKey = JSON.stringify([freshRow.id, contentSha256]);
        if (verificationStatus === "verified" && realCoverage && !kv.get(successKey) && !kv.get(key + contentSha256)) {
          kv.put(successKey, true);
          firstSuccess = true;
        }
      }

      const resultObj = { ownInput, firstSuccess, portal: finalPortal, uploadedDocument, assistantMessage };
      this.ctx.storage.sql.exec(
        `INSERT INTO portal_audit_events (
          id, portal_id, revision, event_type, actor_role, actor_name, slot_id, payload_json, idempotency_key, result_json, created_at
        ) VALUES (?, ?, ?, 'document_uploaded', ?, ?, ?, ?, ?, ?, ?)`,
        generateId("evt"),
        freshRow.id,
        nextRevision,
        params.actorRole ?? "client",
        params.actorName ?? freshRow.client_name,
        params.slotId,
        JSON.stringify({ docId, hashBasis, verificationStatus }),
        params.idempotencyKey ?? null,
        params.idempotencyKey ? JSON.stringify(resultObj) : null,
        now,
      );
    });

    if (replayedResult) return replayedResult;
    return { ownInput, firstSuccess, portal: finalPortal, uploadedDocument, assistantMessage };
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
        return `Verified '${originalFilename}' for ${slotState.slot.title} (renamed to '${renamedFilename}'). All ${portal.totalRequiredSlots} required checklist slots are now 100% verified — select 'Finalize verified packet & sync to monday.com' to complete your submission.`;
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
      return `${monthFailure.summary} If the account opened or closed mid-period, explain it here for reviewer approval.${extraNote}`;
    }

    const bulletReasons = failedChecks.map((f) => f.summary).join(" ");
    return `I checked '${originalFilename}' for ${slotState.slot.title} and flagged ${failedChecks.length} item(s) needing attention: ${bulletReasons} Upload a replacement file or explain any special circumstance here for reviewer review.`;
  }

  /**
   * Logs either a client-reported exception (`client_exception` -> `exception_pending_review`)
   * OR a reviewer-approved waiver (`reviewer_waiver` -> `exception_logged`) depending on actorRole.
   */
  async logSlotExceptionByToken(params: {
    token: string;
    slotId: string;
    reason: string;
    reportedBy?: string;
    actorRole?: "client" | "reviewer";
    idempotencyKey?: string;
  }): Promise<{
    portal: PortalSnapshot;
    exception: PortalExceptionRecord;
    assistantMessage: ChatMessageRecord;
  }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      throw new Error("Portal link is invalid, expired, or revoked.");
    }
    const cleanReason = redactPiiForLlm(params.reason.trim());
    if (cleanReason.length < 6) {
      throw new Error(
        "Provide a specific exception explanation (at least 6 characters) so your reviewer has full audit context.",
      );
    }

    const actorRole = params.actorRole ?? "client";
    const decisionType: DecisionType = actorRole === "reviewer" ? "reviewer_waiver" : "client_exception";

    let replayed: { portal: PortalSnapshot; exception: PortalExceptionRecord; assistantMessage: ChatMessageRecord } | null = null;
    let finalPortal!: PortalSnapshot;
    let exception!: PortalExceptionRecord;
    let assistantMessage!: ChatMessageRecord;

    this.ctx.storage.transactionSync(() => {
      if (params.idempotencyKey) {
        const existingEvent = this.ctx.storage.sql
          .exec<AuditEventRow>(
            "SELECT * FROM portal_audit_events WHERE portal_id = ? AND idempotency_key = ? LIMIT 1",
            auth.portalRow.id,
            params.idempotencyKey,
          )
          .toArray();
        if (existingEvent.length > 0) {
          if (existingEvent[0]!.event_type !== decisionType) {
            throw new Error("Idempotency key was already used for a different operation.");
          }
          if (existingEvent[0]!.result_json) {
            replayed = JSON.parse(existingEvent[0]!.result_json);
            return;
          }
        }
      }

      const freshRow = this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one();
      if (freshRow.status === "finalized" || freshRow.status === "revoked" || Date.parse(freshRow.expires_at) < Date.now()) {
        throw new Error("Portal is already finalized, revoked, or expired.");
      }

      const snap = this.assemblePortalSnapshot(freshRow);
      const slotState = snap.slots.find((s) => s.slot.slotId === params.slotId);
      if (!slotState) {
        throw new Error(`Document slot '${params.slotId}' does not exist on this checklist.`);
      }

      const now = new Date().toISOString();
      const reportedBy = params.reportedBy?.trim() || (actorRole === "reviewer" ? "Workspace Reviewer" : snap.clientName);
      const decisionId = generateId("dec");

      // Supersession rule: client explanation NEVER supersedes an active reviewer decision!
      const hasActiveReviewerDecision =
        slotState.activeDecision?.actorRole === "reviewer";

      if (actorRole === "reviewer") {
        this.ctx.storage.sql.exec(
          "UPDATE portal_decisions SET active = 0 WHERE portal_id = ? AND slot_id = ? AND active = 1",
          freshRow.id,
          params.slotId,
        );
        this.ctx.storage.sql.exec(
          `INSERT INTO portal_decisions (
            id, portal_id, slot_id, decision_type, actor_role, actor_name, reason, active, created_at
          ) VALUES (?, ?, ?, ?, 'reviewer', ?, ?, 1, ?)`,
          decisionId,
          freshRow.id,
          params.slotId,
          decisionType,
          reportedBy,
          cleanReason,
          now,
        );
      } else if (!hasActiveReviewerDecision) {
        this.ctx.storage.sql.exec(
          "UPDATE portal_decisions SET active = 0 WHERE portal_id = ? AND slot_id = ? AND active = 1 AND actor_role = 'client'",
          freshRow.id,
          params.slotId,
        );
        this.ctx.storage.sql.exec(
          `INSERT INTO portal_decisions (
            id, portal_id, slot_id, decision_type, actor_role, actor_name, reason, active, created_at
          ) VALUES (?, ?, ?, 'client_exception', 'client', ?, ?, 1, ?)`,
          decisionId,
          freshRow.id,
          params.slotId,
          reportedBy,
          cleanReason,
          now,
        );
      }

      const nextRevision = Number(freshRow.revision ?? 1) + 1;
      this.ctx.storage.sql.exec(
        "UPDATE portals SET revision = ?, updated_at = ? WHERE id = ?",
        nextRevision,
        now,
        freshRow.id,
      );

      const msgText =
        actorRole === "reviewer"
          ? `Reviewer approved waiver on '${slotState.slot.title}' ("${cleanReason}").`
          : hasActiveReviewerDecision
            ? `Recorded your client note on '${slotState.slot.title}' ("${cleanReason}"). Existing reviewer decision remains in effect.`
            : `Recorded your exception explanation on '${slotState.slot.title}' ("${cleanReason}"). Status is now pending reviewer approval before packet finalization.`;

      assistantMessage = this.insertChatMessage({
        portalId: freshRow.id,
        role: "assistant",
        content: msgText,
        metadata: { slotId: params.slotId, decisionType },
      });

      finalPortal = this.assemblePortalSnapshot(
        this.ctx.storage.sql
          .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", freshRow.id)
          .one(),
      );
      exception = {
        id: decisionId,
        portalId: freshRow.id,
        slotId: params.slotId,
        reason: cleanReason,
        reportedBy,
        createdAt: now,
      };

      const resObj = { portal: finalPortal, exception, assistantMessage };
      this.ctx.storage.sql.exec(
        `INSERT INTO portal_audit_events (
          id, portal_id, revision, event_type, actor_role, actor_name, slot_id, payload_json, idempotency_key, result_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        generateId("evt"),
        freshRow.id,
        nextRevision,
        decisionType,
        actorRole,
        reportedBy,
        params.slotId,
        JSON.stringify({ reason: cleanReason, preservedReviewerDecision: hasActiveReviewerDecision }),
        params.idempotencyKey ?? null,
        params.idempotencyKey ? JSON.stringify(resObj) : null,
        now,
      );
    });

    if (replayed) return replayed;
    return { portal: finalPortal, exception, assistantMessage };
  }

  /**
   * CAS-protected human-in-the-loop proposal application endpoint.
   * Verifies server-signed proposal token, live caller authorization, expectedRevision,
   * and evidenceUploadId/evidenceHash in a single synchronous SQLite transaction.
   */
  async applySignedProposalByToken(params: {
    token: string;
    proposalToken: string;
    expectedRevision: number;
    callerRole: "client" | "reviewer";
    callerActor: string;
    idempotencyKey?: string;
  }): Promise<{
    ok: true;
    portal: PortalSnapshot;
    appliedDecision: PortalDecisionRecord;
  } | {
    ok: false;
    status: number;
    error: string;
    portal?: PortalSnapshot;
  }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      return { ok: false, status: 404, error: "Portal link is invalid, expired, or revoked." };
    }

    const secret = await this.getWorkspaceSigningMaterial(auth.portalRow.workspace_id);
    const verified = await verifyProposalToken(params.proposalToken, secret);
    if (!verified) {
      return { ok: false, status: 400, error: "Proposal signature is invalid or expired. Ask the assistant to generate a fresh proposal." };
    }
    if (verified.workspaceId !== auth.portalRow.workspace_id || verified.portalId !== auth.portalRow.id) {
      return { ok: false, status: 403, error: "Proposal does not belong to this portal." };
    }

    // Strict P0-02 authorization check: live session role must permit this action!
    const reviewerOnlyActions: DecisionType[] = ["verify_override", "flag_deficiency", "reviewer_waiver"];
    if (reviewerOnlyActions.includes(verified.action) && params.callerRole !== "reviewer") {
      return {
        ok: false,
        status: 403,
        error: `Action '${verified.action}' requires an authenticated workspace reviewer session.`,
      };
    }

    let outcome:
      | { ok: true; portal: PortalSnapshot; appliedDecision: PortalDecisionRecord }
      | { ok: false; status: number; error: string; portal?: PortalSnapshot } = {
      ok: false,
      status: 500,
      error: "Transaction did not complete.",
    };

    this.ctx.storage.transactionSync(() => {
      // 1. Scoped idempotency check FIRST
      if (params.idempotencyKey) {
        const prev = this.ctx.storage.sql
          .exec<AuditEventRow>(
            "SELECT * FROM portal_audit_events WHERE portal_id = ? AND idempotency_key = ? LIMIT 1",
            auth.portalRow.id,
            params.idempotencyKey,
          )
          .toArray();
        if (prev.length > 0) {
          if (prev[0]!.event_type !== `proposal_${verified.action}`) {
            outcome = { ok: false, status: 409, error: "Idempotency key was already used for a different operation." };
            return;
          }
          if (prev[0]!.result_json) {
            outcome = JSON.parse(prev[0]!.result_json);
            return;
          }
        }
      }

      const freshRow = this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one();

      if (freshRow.status === "finalized" || freshRow.status === "revoked" || Date.parse(freshRow.expires_at) < Date.now()) {
        outcome = { ok: false, status: 409, error: "Portal is already finalized, revoked, or expired." };
        return;
      }

      const currentRev = Number(freshRow.revision ?? 1);
      if (currentRev !== params.expectedRevision || currentRev !== verified.expectedRevision) {
        outcome = {
          ok: false,
          status: 409,
          error: `Portal state changed (expected revision ${params.expectedRevision}, current revision ${currentRev}). Refresh and review before applying.`,
          portal: this.assemblePortalSnapshot(freshRow),
        };
        return;
      }

      const snap = this.assemblePortalSnapshot(freshRow);
      const slotState = snap.slots.find((s) => s.slot.slotId === verified.slotId);
      if (!slotState) {
        outcome = { ok: false, status: 400, error: `Slot '${verified.slotId}' not found.` };
        return;
      }

      if (verified.evidenceUploadId) {
        const matchingUpload = slotState.uploads.find((u) => u.id === verified.evidenceUploadId);
        if (!matchingUpload || (verified.evidenceHash && matchingUpload.contentSha256 !== verified.evidenceHash)) {
          outcome = {
            ok: false,
            status: 409,
            error: "Referenced uploaded document no longer matches current slot evidence.",
            portal: snap,
          };
          return;
        }
      }

      const now = new Date().toISOString();
      const decisionId = generateId("dec");
      const cleanReason = redactPiiForLlm(verified.reason);
      const hasActiveReviewerDecision =
        slotState.activeDecision?.actorRole === "reviewer";

      if (params.callerRole === "reviewer") {
        this.ctx.storage.sql.exec(
          "UPDATE portal_decisions SET active = 0 WHERE portal_id = ? AND slot_id = ? AND active = 1",
          freshRow.id,
          verified.slotId,
        );
        this.ctx.storage.sql.exec(
          `INSERT INTO portal_decisions (
            id, portal_id, slot_id, decision_type, actor_role, actor_name, reason,
            evidence_upload_id, evidence_hash, override_fields_json, active, created_at
          ) VALUES (?, ?, ?, ?, 'reviewer', ?, ?, ?, ?, ?, 1, ?)`,
          decisionId,
          freshRow.id,
          verified.slotId,
          verified.action,
          params.callerActor,
          cleanReason,
          verified.evidenceUploadId ?? null,
          verified.evidenceHash ?? null,
          verified.overrideFields ? JSON.stringify(verified.overrideFields) : null,
          now,
        );
      } else if (!hasActiveReviewerDecision) {
        this.ctx.storage.sql.exec(
          "UPDATE portal_decisions SET active = 0 WHERE portal_id = ? AND slot_id = ? AND active = 1 AND actor_role = 'client'",
          freshRow.id,
          verified.slotId,
        );
        this.ctx.storage.sql.exec(
          `INSERT INTO portal_decisions (
            id, portal_id, slot_id, decision_type, actor_role, actor_name, reason, active, created_at
          ) VALUES (?, ?, ?, 'client_exception', 'client', ?, ?, 1, ?)`,
          decisionId,
          freshRow.id,
          verified.slotId,
          params.callerActor,
          cleanReason,
          now,
        );
      }

      const nextRevision = currentRev + 1;
      this.ctx.storage.sql.exec(
        "UPDATE portals SET revision = ?, updated_at = ? WHERE id = ?",
        nextRevision,
        now,
        freshRow.id,
      );

      const updatedPortal = this.assemblePortalSnapshot(
        this.ctx.storage.sql
          .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", freshRow.id)
          .one(),
      );

      const appliedDecision: PortalDecisionRecord = {
        id: decisionId,
        portalId: freshRow.id,
        slotId: verified.slotId,
        decisionType: verified.action,
        actorRole: params.callerRole,
        actorName: params.callerActor,
        reason: cleanReason,
        evidenceUploadId: verified.evidenceUploadId,
        evidenceHash: verified.evidenceHash,
        overrideFields: verified.overrideFields,
        active: true,
        createdAt: now,
      };

      outcome = { ok: true, portal: updatedPortal, appliedDecision };
      this.ctx.storage.sql.exec(
        `INSERT INTO portal_audit_events (
          id, portal_id, revision, event_type, actor_role, actor_name, slot_id, payload_json, idempotency_key, result_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        generateId("evt"),
        freshRow.id,
        nextRevision,
        `proposal_${verified.action}`,
        params.callerRole,
        params.callerActor,
        verified.slotId,
        JSON.stringify({ proposalId: verified.proposalId, reason: cleanReason }),
        params.idempotencyKey ?? null,
        params.idempotencyKey ? JSON.stringify(outcome) : null,
        now,
      );
    });

    return outcome;
  }

  async chatWithAssistantByToken(params: {
    token: string;
    message: string;
    logExceptionSlotId?: string;
    actorRole?: "client" | "reviewer";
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
    if (auth.portalRow.status === "finalized" || auth.portalRow.status === "revoked") {
      throw new Error("Portal is already finalized or revoked.");
    }

    const snap = this.assemblePortalSnapshot(auth.portalRow);

    // P0-07: Legacy chat NEVER auto-approves reviewer_waiver (and ignores negated phrases like "do not waive")!
    const incompleteSlots = snap.slots.filter(
      (s) => s.status !== "verified" && s.status !== "exception_logged",
    );
    const negatedWaiver = /\b(?:do\s+not|don'?t|cannot|can'?t|never|refuse|reject|deny)\s+(?:approve|log|grant|accept)?\s*(?:a\s+|an\s+|the\s+)?(?:waive|waiver|exception)\b/i.test(
      cleanMsg,
    );
    const conversationalExceptionIntent =
      !negatedWaiver &&
      /\b(?:account\s+(?:closed|opened)|closed\s+in\s+[a-z]+|don'?t\s+have|do\s+not\s+have|not\s+applicable|exempt|log\s+an?\s+exception|newly\s+incorporated)\b/i.test(
        cleanMsg,
      );

    let targetExceptionSlotId = negatedWaiver ? undefined : params.logExceptionSlotId?.trim();
    if (!targetExceptionSlotId && conversationalExceptionIntent && incompleteSlots.length > 0) {
      const needsAttnMonthSlot = incompleteSlots.find((s) => s.missingMonths.length > 0);
      targetExceptionSlotId = (needsAttnMonthSlot ?? incompleteSlots[0]!).slot.slotId;
    }

    if (targetExceptionSlotId && cleanMsg.length >= 6) {
      // Single atomic transaction committing client message + client_exception decision + assistant message + audit + revision
      let finalPortal!: PortalSnapshot;
      let clientMessage!: ChatMessageRecord;
      let assistantMessage!: ChatMessageRecord;
      let loggedException!: PortalExceptionRecord;

      this.ctx.storage.transactionSync(() => {
        const freshRow = this.ctx.storage.sql
          .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
          .one();
        if (freshRow.status === "finalized" || freshRow.status === "revoked" || Date.parse(freshRow.expires_at) < Date.now()) {
          throw new Error("Portal is already finalized, revoked, or expired.");
        }
        const freshSnap = this.assemblePortalSnapshot(freshRow);
        const slotState = freshSnap.slots.find((s) => s.slot.slotId === targetExceptionSlotId);
        if (!slotState) {
          throw new Error(`Document slot '${targetExceptionSlotId}' does not exist on this checklist.`);
        }
        const now = new Date().toISOString();
        const decisionId = generateId("dec");
        const safeReason = redactPiiForLlm(cleanMsg);
        const hasActiveReviewerDecision = slotState.activeDecision?.actorRole === "reviewer";

        clientMessage = this.insertChatMessage({
          portalId: freshRow.id,
          role: "client",
          content: cleanMsg,
        });

        if (!hasActiveReviewerDecision) {
          this.ctx.storage.sql.exec(
            "UPDATE portal_decisions SET active = 0 WHERE portal_id = ? AND slot_id = ? AND active = 1 AND actor_role = 'client'",
            freshRow.id,
            targetExceptionSlotId,
          );
          this.ctx.storage.sql.exec(
            `INSERT INTO portal_decisions (
              id, portal_id, slot_id, decision_type, actor_role, actor_name, reason, active, created_at
            ) VALUES (?, ?, ?, 'client_exception', 'client', ?, ?, 1, ?)`,
            decisionId,
            freshRow.id,
            targetExceptionSlotId,
            freshSnap.clientName,
            safeReason,
            now,
          );
        }

        const nextRev = Number(freshRow.revision ?? 1) + 1;
        this.ctx.storage.sql.exec(
          "UPDATE portals SET revision = ?, updated_at = ? WHERE id = ?",
          nextRev,
          now,
          freshRow.id,
        );

        const msgText = hasActiveReviewerDecision
          ? `Recorded your client note on '${slotState.slot.title}' ("${safeReason}"). Existing reviewer decision remains in effect.`
          : `Recorded your exception explanation on '${slotState.slot.title}' ("${safeReason}"). Status is now pending reviewer approval before packet finalization.`;

        assistantMessage = this.insertChatMessage({
          portalId: freshRow.id,
          role: "assistant",
          content: msgText,
          metadata: { slotId: targetExceptionSlotId, decisionType: "client_exception" },
        });

        this.ctx.storage.sql.exec(
          `INSERT INTO portal_audit_events (
            id, portal_id, revision, event_type, actor_role, actor_name, slot_id, payload_json, created_at
          ) VALUES (?, ?, ?, 'client_exception', 'client', ?, ?, ?, ?)`,
          generateId("evt"),
          freshRow.id,
          nextRev,
          freshSnap.clientName,
          targetExceptionSlotId,
          JSON.stringify({ reason: safeReason, preservedReviewerDecision: hasActiveReviewerDecision }),
          now,
        );

        finalPortal = this.assemblePortalSnapshot(
          this.ctx.storage.sql
            .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", freshRow.id)
            .one(),
        );
        loggedException = {
          id: decisionId,
          portalId: freshRow.id,
          slotId: targetExceptionSlotId,
          reason: safeReason,
          reportedBy: freshSnap.clientName,
          createdAt: now,
        };
      });

      const budget = this.readTokenBudget(snap.workspaceId);
      return {
        portal: finalPortal,
        clientMessage,
        assistantMessage,
        loggedException,
        tokenBudgetExhausted: budget.exhausted,
      };
    }

    let replyText = "";
    if (!params.forceDeterministic && this.env.AI) {
      const res = await this.reserveAiTokens({ workspaceId: snap.workspaceId, maxTokens: 700 });
      if (res.ok) {
        let usage: AiRunUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
        const slotContext = snap.slots
          .map((s) => {
            const gap = s.missingMonthsSummary ? ` (${s.missingMonthsSummary})` : "";
            const latestFail = s.latestChecks
              .filter((c) => !c.passed)
              .map((c) => redactPiiForLlm(c.summary))
              .join("; ");
            return `- ${s.slot.title} [${s.status}]${gap}${latestFail ? ` — Issues: ${latestFail}` : ""}`;
          })
          .join("\n");

        const systemPrompt = [
          `You are ClearIntake's helpful B2B client onboarding assistant for client entity '${snap.clientEntityName}'.`,
          `Current checklist state (${snap.completedSlots}/${snap.totalRequiredSlots} slots complete):`,
          slotContext,
          "Reply kindly in 2-3 plain sentences explaining exactly what is verified, what specific months, COI dates, or Tax IDs are still needed, and remind the client they can explain if a document is unavailable so a reviewer can review an exception.",
        ].join("\n");

        try {
          const safeMsg = redactPiiForLlm(cleanMsg);
          const aiRes: unknown = await this.env.AI.run(
            (this.env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast") as keyof AiModels,
            {
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: safeMsg },
              ],
              max_tokens: 220,
              temperature: 0.2,
            } as never,
          );
          if (aiRes && typeof aiRes === "object") {
            const rec = aiRes as Record<string, unknown>;
            if (typeof rec.response === "string" && rec.response.trim()) {
              replyText = redactPiiForLlm(rec.response.trim());
            }
            const pTok = Math.ceil((systemPrompt.length + safeMsg.length) / 4);
            const cTok = replyText ? Math.ceil(replyText.length / 4) : 20;
            usage = { promptTokens: pTok, completionTokens: cTok, totalTokens: pTok + cTok };
          }
        } catch {
          // Fallback to deterministic guidance below
        } finally {
          await this.settleAiTokens({ workspaceId: snap.workspaceId, reservationId: res.reservationId, usage });
        }
      }
    }

    if (!replyText) {
      replyText = this.buildDeterministicChatReply(snap);
    }

    let clientMessage!: ChatMessageRecord;
    let assistantMessage!: ChatMessageRecord;
    let finalPortal!: PortalSnapshot;

    this.ctx.storage.transactionSync(() => {
      const freshRow = this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one();
      if (freshRow.status === "finalized" || freshRow.status === "revoked" || Date.parse(freshRow.expires_at) < Date.now()) {
        throw new Error("Portal is already finalized, revoked, or expired.");
      }
      clientMessage = this.insertChatMessage({
        portalId: freshRow.id,
        role: "client",
        content: cleanMsg,
      });
      assistantMessage = this.insertChatMessage({
        portalId: freshRow.id,
        role: "assistant",
        content: replyText,
      });
      const nextRev = Number(freshRow.revision ?? 1) + 1;
      this.ctx.storage.sql.exec(
        "UPDATE portals SET revision = ?, updated_at = ? WHERE id = ?",
        nextRev,
        new Date().toISOString(),
        freshRow.id,
      );
      finalPortal = this.assemblePortalSnapshot(
        this.ctx.storage.sql
          .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", freshRow.id)
          .one(),
      );
    });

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
      return `All ${snap.totalRequiredSlots} required document slots for ${snap.clientEntityName} are verified or have a reviewer-approved waiver. Use 'Finalize verified packet & sync to monday.com' to send your completed dossier.`;
    }
    const details = incomplete.map((s) => {
      if (s.status === "exception_pending_review") {
        return `${s.slot.title} (exception explanation pending reviewer approval)`;
      }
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
    return `Here is where your packet for ${snap.clientEntityName} stands (${snap.completedSlots}/${snap.totalRequiredSlots} complete): ${details.join("; ")}. Upload the remaining document(s) into their slot cards, or reply telling me why a document is unavailable so your reviewer can evaluate a waiver.`;
  }

  /**
   * Durable finalization: commits finalized packet + exclusive 60s sync lease inside
   * transactionSync() BEFORE calling external monday.com API/webhooks.
   */
  async finalizePortalByToken(params: {
    token: string;
    mondayApiTokenOverride?: string;
    idempotencyKey?: string;
    actorRole?: "client" | "reviewer";
    actorName?: string;
  }): Promise<{
    portal: PortalSnapshot;
    packet: VerifiedPacket;
  }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      throw new Error("Portal link is invalid, expired, or revoked.");
    }

    let replayed: { portal: PortalSnapshot; packet: VerifiedPacket } | null = null;
    let snapBeforeSync!: PortalSnapshot;
    let initialPacket!: VerifiedPacket;
    let attemptId = "";
    const actorRole = params.actorRole ?? "client";
    const actorName = params.actorName ?? auth.portalRow.client_name;

    this.ctx.storage.transactionSync(() => {
      if (params.idempotencyKey) {
        const prev = this.ctx.storage.sql
          .exec<AuditEventRow>(
            "SELECT * FROM portal_audit_events WHERE portal_id = ? AND idempotency_key = ? LIMIT 1",
            auth.portalRow.id,
            params.idempotencyKey,
          )
          .toArray();
        if (prev.length > 0) {
          if (prev[0]!.event_type !== "packet_finalized") {
            throw new Error("Idempotency key was already used for a different operation.");
          }
          if (prev[0]!.result_json) {
            replayed = JSON.parse(prev[0]!.result_json);
            return;
          }
        }
      }

      const freshRow = this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one();

      if (freshRow.status === "finalized" && freshRow.packet_json) {
        replayed = {
          portal: this.assemblePortalSnapshot(freshRow),
          packet: JSON.parse(freshRow.packet_json) as VerifiedPacket,
        };
        return;
      }
      if (freshRow.status === "revoked" || Date.parse(freshRow.expires_at) < Date.now()) {
        throw new Error("Portal link is expired or revoked.");
      }

      const snap = this.assemblePortalSnapshot(freshRow);
      // Strict P0-02 gate: exception_pending_review blocks finalization!
      const blockingSlots = snap.slots.filter(
        (s) => s.slot.required && s.status !== "verified" && s.status !== "exception_logged",
      );
      if (blockingSlots.length > 0) {
        throw new Error(
          `Cannot finalize yet: ${blockingSlots.length} required slot(s) still need verification or reviewer waiver approval (${blockingSlots.map((b) => b.slot.title).join(", ")}).`,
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
      const nowIso = new Date().toISOString();
      attemptId = generateId("sync");
      const leaseUntil = new Date(Date.now() + 60_000).toISOString();

      const pendingSync: MondaySyncReceipt = {
        syncedAt: nowIso,
        mode: "dry_run_ready",
        boardId: snap.mondayBoardId,
        itemId: snap.mondayItemId,
        columnValuesUpdated: {},
        summaryUpdateBody: "Pending monday.com synchronization...",
        mutations: [],
      };

      initialPacket = {
        packetId: generateId("pkt"),
        portalId: snap.portalId,
        workspaceId: snap.workspaceId,
        clientName: snap.clientName,
        clientEntityName: snap.clientEntityName,
        templateName: snap.template.name,
        compiledAt: nowIso,
        overallResolution: hasException ? "verified_with_exceptions" : "verified_complete",
        consolidatedFields: snap.consolidatedFields,
        items,
        mondaySync: pendingSync,
      };

      const nextRev = Number(freshRow.revision ?? 1) + 1;
      this.ctx.storage.sql.exec(
        `UPDATE portals
         SET status = 'finalized', revision = ?, packet_json = ?, monday_sync_status = 'pending',
             monday_sync_attempt_id = ?, monday_sync_lease_until = ?, updated_at = ?
         WHERE id = ?`,
        nextRev,
        JSON.stringify(initialPacket),
        attemptId,
        leaseUntil,
        nowIso,
        snap.portalId,
      );

      // P1-22: ALWAYS insert mandatory packet_finalized audit event inside the domain transaction!
      const committedPortal = this.assemblePortalSnapshot(
        this.ctx.storage.sql
          .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", snap.portalId)
          .one(),
      );
      this.ctx.storage.sql.exec(
        `INSERT INTO portal_audit_events (
          id, portal_id, revision, event_type, actor_role, actor_name, payload_json, idempotency_key, result_json, created_at
        ) VALUES (?, ?, ?, 'packet_finalized', ?, ?, ?, ?, ?, ?)`,
        generateId("evt"),
        snap.portalId,
        nextRev,
        actorRole,
        actorName,
        JSON.stringify({ packetId: initialPacket.packetId, attemptId }),
        params.idempotencyKey ?? null,
        params.idempotencyKey ? JSON.stringify({ portal: committedPortal, packet: initialPacket }) : null,
        nowIso,
      );

      snapBeforeSync = snap;
    });

    if (replayed) return replayed;

    // External network dispatch strictly outside SQLite transaction
    const mondayToken =
      params.mondayApiTokenOverride?.trim() ||
      readOptionalEnvSecret(this.env, "MONDAY_API_TOKEN");

    let mondaySync: MondaySyncReceipt;
    let syncStatus: MondaySyncStatus = "dry_run_ready";
    try {
      mondaySync = await executeMondaySync({
        mondayApiToken: mondayToken,
        webhookUrl: auth.meta.plan_tier === "free" ? undefined : auth.meta.webhook_url ?? undefined,
        boardId: snapBeforeSync.mondayBoardId,
        itemId: snapBeforeSync.mondayItemId,
        clientName: snapBeforeSync.clientName,
        clientEntityName: snapBeforeSync.clientEntityName,
        template: snapBeforeSync.template,
        slots: snapBeforeSync.slots,
        consolidatedFields: snapBeforeSync.consolidatedFields,
      });
      syncStatus = mondaySync.mode === "live_api" ? "synced" : "dry_run_ready";
    } catch {
      syncStatus = "failed";
      mondaySync = initialPacket.mondaySync;
    }

    const completedPacket: VerifiedPacket = {
      ...initialPacket,
      mondaySync,
    };

    // Guard completion write AND completion side-effects by attemptId ownership
    const nowIso = new Date().toISOString();
    this.ctx.storage.transactionSync(() => {
      const checkRow = this.ctx.storage.sql
        .exec<{ monday_sync_attempt_id: string | null }>(
          "SELECT monday_sync_attempt_id FROM portals WHERE id = ? LIMIT 1",
          snapBeforeSync.portalId,
        )
        .one();
      if (checkRow.monday_sync_attempt_id !== attemptId) {
        return; // Stale attempt superseded by another recovery attempt
      }
      this.ctx.storage.sql.exec(
        `UPDATE portals
         SET packet_json = ?, monday_sync_json = ?, monday_sync_status = ?, monday_sync_lease_until = NULL, updated_at = ?
         WHERE id = ? AND monday_sync_attempt_id = ?`,
        JSON.stringify(completedPacket),
        JSON.stringify(mondaySync),
        syncStatus,
        nowIso,
        snapBeforeSync.portalId,
        attemptId,
      );

      this.insertChatMessage({
        portalId: snapBeforeSync.portalId,
        role: "assistant",
        content: `Packet '${completedPacket.packetId}' finalized and structured fields prepared for board '${snapBeforeSync.mondayBoardId}' / item '${snapBeforeSync.mondayItemId}'.`,
        metadata: { packetId: completedPacket.packetId, syncStatus },
      });
    });

    const finalPortal = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one(),
    );
    return { portal: finalPortal, packet: completedPacket };
  }

  /**
   * Reviewer-only lease-guarded recovery transition for failed or expired-pending monday.com syncs.
   * Reuses the immutable finalized packet without ever creating a duplicate packet or recomputing fields.
   */
  async retryMondaySyncByToken(params: {
    token: string;
    mondayApiTokenOverride?: string;
    actorName?: string;
  }): Promise<{ ok: true; portal: PortalSnapshot } | { ok: false; status: number; error: string }> {
    const auth = await this.authenticatePortalToken(params.token);
    if (!auth) {
      return { ok: false, status: 404, error: "Portal link is invalid, expired, or revoked." };
    }

    let attemptId = "";
    let snap!: PortalSnapshot;
    let existingPacket!: VerifiedPacket;
    let conflictError: string | null = null;

    this.ctx.storage.transactionSync(() => {
      const freshRow = this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", auth.portalRow.id)
        .one();
      if (freshRow.status !== "finalized" || !freshRow.packet_json) {
        conflictError = "Portal has not been finalized yet.";
        return;
      }
      const isFailed = freshRow.monday_sync_status === "failed";
      const isExpiredPending =
        freshRow.monday_sync_status === "pending" &&
        freshRow.monday_sync_lease_until !== null &&
        Date.parse(freshRow.monday_sync_lease_until) <= Date.now();

      if (!isFailed && !isExpiredPending) {
        conflictError = `Sync retry is only permitted for failed or expired pending syncs (current status: '${freshRow.monday_sync_status}').`;
        return;
      }

      attemptId = generateId("sync");
      const leaseUntil = new Date(Date.now() + 60_000).toISOString();
      this.ctx.storage.sql.exec(
        `UPDATE portals SET monday_sync_status = 'pending', monday_sync_attempt_id = ?, monday_sync_lease_until = ?, updated_at = ?
         WHERE id = ?`,
        attemptId,
        leaseUntil,
        new Date().toISOString(),
        freshRow.id,
      );
      snap = this.assemblePortalSnapshot(freshRow);
      existingPacket = JSON.parse(freshRow.packet_json) as VerifiedPacket;
    });

    if (conflictError) {
      return { ok: false, status: 409, error: conflictError };
    }

    const mondayToken =
      params.mondayApiTokenOverride?.trim() ||
      readOptionalEnvSecret(this.env, "MONDAY_API_TOKEN");

    // Reconstruct immutable slot views from existingPacket so post-finalization COI expiry never alters dispatch!
    const immutableSlots: PortalSlotState[] = snap.template.slots.map((slot) => {
      const pItem = existingPacket.items.find((i) => i.slotId === slot.slotId);
      return {
        slot,
        status: pItem?.resolution === "exception_logged" ? "exception_logged" : "verified",
        uploads: (pItem?.canonicalFilenames ?? []).map((fn, idx) => ({
          id: `imm_${idx}`,
          portalId: existingPacket.portalId,
          slotId: slot.slotId,
          originalFilename: fn,
          renamedFilename: fn,
          contentPreview: "",
          contentSha256: pItem?.contentHashes[idx] ?? "",
          hashBasis: "original_bytes" as const,
          verificationStatus: "verified" as const,
          checks: [],
          extracted: pItem?.extracted ?? {},
          createdAt: existingPacket.compiledAt,
        })),
        aggregatedCoveredMonths: pItem?.extracted.coveredMonths ?? [],
        missingMonths: [],
        missingMonthsSummary: null,
        exception: pItem?.exceptionReason
          ? {
              id: "imm_exc",
              portalId: existingPacket.portalId,
              slotId: slot.slotId,
              reason: pItem.exceptionReason,
              reportedBy: existingPacket.clientName,
              createdAt: existingPacket.compiledAt,
            }
          : null,
        latestChecks: [],
        extracted: pItem?.extracted ?? {},
      };
    });

    let mondaySync: MondaySyncReceipt;
    let nextStatus: MondaySyncStatus = "dry_run_ready";
    try {
      mondaySync = await executeMondaySync({
        mondayApiToken: mondayToken,
        webhookUrl: auth.meta.plan_tier === "free" ? undefined : auth.meta.webhook_url ?? undefined,
        boardId: snap.mondayBoardId,
        itemId: snap.mondayItemId,
        clientName: existingPacket.clientName,
        clientEntityName: existingPacket.clientEntityName,
        template: snap.template,
        slots: immutableSlots,
        consolidatedFields: existingPacket.consolidatedFields,
      });
      nextStatus = mondaySync.mode === "live_api" ? "synced" : "dry_run_ready";
    } catch {
      nextStatus = "failed";
      mondaySync = existingPacket.mondaySync;
    }

    const updatedPacket: VerifiedPacket = { ...existingPacket, mondaySync };
    const nowIso = new Date().toISOString();
    this.ctx.storage.transactionSync(() => {
      const checkRow = this.ctx.storage.sql
        .exec<{ monday_sync_attempt_id: string | null; revision: number }>(
          "SELECT monday_sync_attempt_id, revision FROM portals WHERE id = ? LIMIT 1",
          snap.portalId,
        )
        .one();
      if (checkRow.monday_sync_attempt_id !== attemptId) return;
      this.ctx.storage.sql.exec(
        `UPDATE portals
         SET packet_json = ?, monday_sync_json = ?, monday_sync_status = ?, monday_sync_lease_until = NULL, updated_at = ?
         WHERE id = ? AND monday_sync_attempt_id = ?`,
        JSON.stringify(updatedPacket),
        JSON.stringify(mondaySync),
        nextStatus,
        nowIso,
        snap.portalId,
        attemptId,
      );
      this.ctx.storage.sql.exec(
        `INSERT INTO portal_audit_events (
          id, portal_id, revision, event_type, actor_role, actor_name, payload_json, created_at
        ) VALUES (?, ?, ?, 'monday_sync_retry', 'reviewer', ?, ?, ?)`,
        generateId("evt"),
        snap.portalId,
        checkRow.revision,
        params.actorName ?? "Workspace Reviewer",
        JSON.stringify({ attemptId, nextStatus }),
        nowIso,
      );
    });

    const finalPortal = this.assemblePortalSnapshot(
      this.ctx.storage.sql
        .exec<PortalRow>("SELECT * FROM portals WHERE id = ? LIMIT 1", snap.portalId)
        .one(),
    );
    return { ok: true, portal: finalPortal };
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

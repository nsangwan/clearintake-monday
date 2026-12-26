export type FlatMetaRecord = Record<
  string,
  string | number | boolean | null | undefined | string[]
>;

export type ColumnValuePayload = string | { label: string } | { date: string };

export type TaxIdType = "PAN" | "GSTIN" | "EIN" | "VAT" | "IBAN";

export type ExtractableFieldKey =
  | "tax_id"
  | "closing_balance"
  | "iban"
  | "signed_date"
  | "signatory_name"
  | "covered_months"
  | "expiration_date"
  | "coverage_limit";

export type MappedFieldKey = ExtractableFieldKey | "intake_status";

export interface MondayColumnMapping {
  fieldKey: MappedFieldKey;
  mondayColumnId: string;
  mondayColumnTitle: string;
  mondayColumnType: "text" | "numbers" | "date" | "status";
}

export interface MonthCoverageRule {
  expectedStartMonth: string; // YYYY-MM
  expectedEndMonth: string; // YYYY-MM
  requiredMonths: string[]; // Contiguous YYYY-MM array
}

export type DocumentKind =
  | "bank_statement"
  | "tax_certificate"
  | "signed_agreement"
  | "bank_payout_proof"
  | "insurance_certificate"
  | "generic";

export interface VerificationSlotSpec {
  slotId: string;
  title: string;
  description: string;
  required: boolean;
  documentKind: DocumentKind;
  monthCoverage?: MonthCoverageRule;
  allowedTaxIdTypes?: TaxIdType[];
  requireEntityNameMatch: boolean;
  requireSignature: boolean;
  requireUnexpired?: boolean;
  requiredCoverageTypes?: string[];
  minPages: number;
  extractFields: ExtractableFieldKey[];
}

export interface CompiledTemplateSpec {
  templateId: string;
  name: string;
  sourcePrompt: string;
  compiledBy: "workers-ai" | "deterministic-fallback";
  requireGlobalEntityMatch: boolean;
  slots: VerificationSlotSpec[];
  columnMappings: MondayColumnMapping[];
  createdAt: string;
}

export type CheckCategory =
  | "legibility"
  | "tax_id_checksum"
  | "month_coverage"
  | "entity_name_match"
  | "signature"
  | "min_pages"
  | "expiration_date";

export interface InsurancePolicyEvidence {
  coverageType: string;
  effectiveDate?: string;
  expirationDate?: string;
  policyNumberMasked?: string;
  limits: {
    eachOccurrence?: number;
    generalAggregate?: number;
    currency?: string;
  };
  sourceDocumentId?: string;
}

export type EntityMatchGrade =
  | "exact_legal"
  | "explicit_dba"
  | "abbreviated_candidate"
  | "mismatch";

export interface CheckFinding {
  check: CheckCategory;
  passed: boolean;
  summary: string;
  detail?: string;
  repairHint?: typeof import("./upgrade").repairLinks & {
    detectedMonths?: string[];
    coveredRequired?: string[];
    missingMonths?: string[];
    recommendedAction: string;
  };
  details?: FlatMetaRecord;
}

export interface ExtractedDocumentFields {
  entityName?: string;
  dbaName?: string;
  entityMatchGrade?: EntityMatchGrade;
  taxId?: string;
  taxIdType?: TaxIdType;
  iban?: string;
  closingBalance?: number;
  currency?: string;
  signedDate?: string;
  signatoryName?: string;
  coveredMonths?: string[];
  estimatedPages?: number;
  pageCountVerified?: number | null;
  expirationDate?: string;
  coverageLimit?: number;
  policies?: InsurancePolicyEvidence[];
}

export type SlotStatusValue =
  | "pending"
  | "needs_attention"
  | "verified"
  | "exception_pending_review"
  | "exception_logged";

export type HashBasis = "original_bytes" | "extracted_text" | "pasted_text";

export interface PortalDocumentRecord {
  id: string;
  portalId: string;
  slotId: string;
  originalFilename: string;
  renamedFilename: string;
  contentPreview: string;
  contentSha256: string;
  hashBasis: HashBasis;
  pageCountVerified?: number | null;
  verificationStatus: "verified" | "needs_attention" | "rejected";
  checks: CheckFinding[];
  extracted: ExtractedDocumentFields;
  aiInspectionNote?: string;
  createdAt: string;
}

export type DecisionType =
  | "client_exception"
  | "reviewer_waiver"
  | "verify_override"
  | "flag_deficiency";

export interface PortalDecisionRecord {
  id: string;
  portalId: string;
  slotId: string;
  decisionType: DecisionType;
  actorRole: "client" | "reviewer";
  actorName: string;
  reason: string;
  evidenceUploadId?: string;
  evidenceHash?: string;
  overrideFields?: {
    entityName?: string;
    expirationDate?: string;
    taxId?: string;
  };
  active: boolean;
  createdAt: string;
}

export interface PortalExceptionRecord {
  id: string;
  portalId: string;
  slotId: string;
  reason: string;
  reportedBy: string;
  createdAt: string;
}

export interface ChatMessageRecord {
  id: string;
  portalId: string;
  role: "assistant" | "client" | "system";
  content: string;
  metadata?: FlatMetaRecord;
  createdAt: string;
}

export interface PortalSlotState {
  slot: VerificationSlotSpec;
  status: SlotStatusValue;
  uploads: PortalDocumentRecord[];
  aggregatedCoveredMonths: string[];
  missingMonths: string[];
  missingMonthsSummary: string | null;
  exception: PortalExceptionRecord | null;
  activeDecision?: PortalDecisionRecord | null;
  decisions?: PortalDecisionRecord[];
  latestChecks: CheckFinding[];
  extracted: ExtractedDocumentFields;
}

export type PortalLifecycleStatus =
  | "open"
  | "in_progress"
  | "ready_to_finalize"
  | "finalized"
  | "revoked";

export interface MondayGraphqlMutationEntry {
  operationName: string;
  query: string;
  variables: Record<string, string>;
}

export interface MondaySyncReceipt {
  syncedAt: string;
  mode: "live_api" | "dry_run_ready";
  boardId: string;
  itemId: string;
  columnValuesUpdated: Record<string, ColumnValuePayload>;
  summaryUpdateBody: string;
  mutations: MondayGraphqlMutationEntry[];
  remoteResponseJson?: string;
  webhookDelivered?: boolean;
}

export interface VerifiedPacketItem {
  slotId: string;
  slotTitle: string;
  resolution: "verified" | "exception_logged";
  canonicalFilenames: string[];
  contentHashes: string[];
  extracted: ExtractedDocumentFields;
  exceptionReason?: string;
}

export interface VerifiedPacket {
  packetId: string;
  portalId: string;
  workspaceId: string;
  clientName: string;
  clientEntityName: string;
  templateName: string;
  compiledAt: string;
  overallResolution: "verified_complete" | "verified_with_exceptions";
  consolidatedFields: Record<string, string | number | string[] | null>;
  items: VerifiedPacketItem[];
  mondaySync: MondaySyncReceipt;
}

export type MondaySyncStatus = "none" | "pending" | "synced" | "dry_run_ready" | "failed";

export interface PortalSnapshot {
  portalId: string;
  workspaceId: string;
  revision: number;
  token: string;
  portalUrlPath: string;
  clientName: string;
  clientEmail: string;
  clientEntityName: string;
  mondayBoardId: string;
  mondayItemId: string;
  status: PortalLifecycleStatus;
  mondaySyncStatus: MondaySyncStatus;
  completionPercent: number;
  completedSlots: number;
  totalRequiredSlots: number;
  template: CompiledTemplateSpec;
  slots: PortalSlotState[];
  consolidatedFields: Record<string, string | number | string[] | null>;
  chatMessages: ChatMessageRecord[];
  packet: VerifiedPacket | null;
  mondaySync: MondaySyncReceipt | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type PlanTier = "free" | "pro_monday_mor" | "pro_polar" | "pro_dodo";

export interface AiTokenBudgetSnapshot {
  workspaceId: string;
  yearMonth: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  monthlyTokenCap: number;
  remainingTokens: number;
  exhausted: boolean;
  requestCount: number;
}

export interface WorkspaceEntitlementState {
  workspaceId: string;
  planTier: PlanTier;
  billingProvider: "none" | "monday_mor" | "polar" | "dodo";
  billingSubscriptionId: string | null;
  monthlyTokenCap: number;
  webhookUrl: string | null;
  mondayBoardId: string | null;
  updatedAt: string;
}

export interface WorkspaceOverview {
  workspaceId: string;
  entitlement: WorkspaceEntitlementState;
  tokenBudget: AiTokenBudgetSnapshot;
  templates: CompiledTemplateSpec[];
  portals: Array<{
    portalId: string;
    token: string | null;
    portalUrlPath: string | null;
    redacted?: boolean;
    clientName: string;
    clientEntityName: string;
    templateName: string;
    mondayBoardId: string;
    mondayItemId: string;
    status: PortalLifecycleStatus;
    completionPercent: number;
    completedSlots: number;
    totalRequiredSlots: number;
    updatedAt: string;
  }>;
}

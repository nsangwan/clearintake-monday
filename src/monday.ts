import type {
  ColumnValuePayload,
  CompiledTemplateSpec,
  MondayGraphqlMutationEntry,
  MondaySyncReceipt,
  PortalSlotState,
} from "./types";

export function consolidateVerifiedFields(
  slots: PortalSlotState[],
): Record<string, string | number | string[] | null> {
  const out: Record<string, string | number | string[] | null> = {
    tax_id: null,
    tax_id_type: null,
    iban: null,
    closing_balance: null,
    currency: null,
    signed_date: null,
    signatory_name: null,
    covered_months: null,
    expiration_date: null,
    coverage_limit: null,
  };

  const allMonths = new Set<string>();
  for (const s of slots) {
    // Only slots whose resolved status is "verified" or reviewer-approved "exception_logged"
    // and have NO active flag_deficiency may contribute authoritative fields.
    if (
      (s.status !== "verified" && s.status !== "exception_logged") ||
      s.activeDecision?.decisionType === "flag_deficiency"
    ) {
      continue;
    }
    if (s.extracted.taxId && !out.tax_id) {
      out.tax_id = s.extracted.taxId;
      out.tax_id_type = s.extracted.taxIdType ?? null;
    }
    if (s.extracted.iban && !out.iban) {
      out.iban = s.extracted.iban;
    }
    if (s.extracted.closingBalance !== undefined) {
      out.closing_balance = s.extracted.closingBalance;
      if (s.extracted.currency) out.currency = s.extracted.currency;
    }
    if (s.extracted.signedDate && !out.signed_date) {
      out.signed_date = s.extracted.signedDate;
    }
    if (s.extracted.signatoryName && !out.signatory_name) {
      out.signatory_name = s.extracted.signatoryName;
    }
    if (s.extracted.expirationDate) {
      if (!out.expiration_date || s.extracted.expirationDate < String(out.expiration_date)) {
        out.expiration_date = s.extracted.expirationDate;
      }
    }
    if (s.extracted.coverageLimit !== undefined) {
      out.coverage_limit = Math.max(Number(out.coverage_limit ?? 0), s.extracted.coverageLimit);
    }
    for (const ym of s.aggregatedCoveredMonths) {
      allMonths.add(ym);
    }
  }
  if (allMonths.size > 0) {
    out.covered_months = Array.from(allMonths).sort();
  }
  return out;
}

export function buildMondaySyncMutations(params: {
  boardId: string;
  itemId: string;
  clientName: string;
  clientEntityName: string;
  template: CompiledTemplateSpec;
  slots: PortalSlotState[];
  consolidatedFields: Record<string, string | number | string[] | null>;
}): {
  columnValuesObject: Record<string, ColumnValuePayload>;
  summaryUpdateBody: string;
  mutations: MondayGraphqlMutationEntry[];
} {
  const hasExceptions = params.slots.some((s) => s.status === "exception_logged");
  const statusLabel = hasExceptions ? "Verified with Exception" : "Verified";

  const columnValuesObject: Record<string, ColumnValuePayload> = {};

  for (const mapping of params.template.columnMappings) {
    if (mapping.fieldKey === "intake_status") {
      columnValuesObject[mapping.mondayColumnId] = { label: statusLabel };
      continue;
    }
    const val = params.consolidatedFields[mapping.fieldKey];
    if (val === null || val === undefined) continue;

    if (mapping.mondayColumnType === "numbers") {
      if (typeof val === "number") {
        columnValuesObject[mapping.mondayColumnId] = String(val);
      }
    } else if (mapping.mondayColumnType === "date") {
      if (typeof val === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(val)) {
        columnValuesObject[mapping.mondayColumnId] = { date: val };
      }
    } else {
      columnValuesObject[mapping.mondayColumnId] = Array.isArray(val) ? val.join(", ") : String(val);
    }
  }

  const slotLines = params.slots.map((s) => {
    if (s.status === "exception_logged" && s.exception) {
      return `• [EXCEPTION LOGGED] ${s.slot.title} — Client exception reason: "${s.exception.reason}"`;
    }
    const files = s.uploads.map((u) => u.renamedFilename).join(", ");
    return `• [VERIFIED] ${s.slot.title} — Canonical file(s): ${files || "verified"}`;
  });

  const extractedSummaryLines: string[] = [];
  if (params.consolidatedFields.tax_id) {
    extractedSummaryLines.push(
      `Tax ID (${params.consolidatedFields.tax_id_type ?? "Verified"}): ${params.consolidatedFields.tax_id}`,
    );
  }
  if (params.consolidatedFields.iban) {
    extractedSummaryLines.push(`Payout IBAN: ${params.consolidatedFields.iban}`);
  }
  if (params.consolidatedFields.closing_balance !== null) {
    const curr = params.consolidatedFields.currency ? `${params.consolidatedFields.currency} ` : "";
    extractedSummaryLines.push(
      `Closing Balance / Spend: ${curr}${params.consolidatedFields.closing_balance}`,
    );
  }
  if (params.consolidatedFields.signed_date) {
    extractedSummaryLines.push(`Execution Signed Date: ${params.consolidatedFields.signed_date}`);
  }
  if (params.consolidatedFields.expiration_date) {
    extractedSummaryLines.push(`COI Policy Expiration: ${params.consolidatedFields.expiration_date}`);
  }
  if (params.consolidatedFields.coverage_limit !== null && params.consolidatedFields.coverage_limit !== undefined) {
    extractedSummaryLines.push(`COI Coverage Limit: $${Number(params.consolidatedFields.coverage_limit).toLocaleString("en-US")}`);
  }

  const summaryUpdateBody = [
    `ClearIntake Packet ${statusLabel} for ${params.clientEntityName} (${params.clientName})`,
    `Checklist: ${params.template.name}`,
    "",
    "Slot Verification Breakdown:",
    ...slotLines,
    ...(extractedSummaryLines.length > 0
      ? ["", "Extracted Deterministic Fields:", ...extractedSummaryLines.map((l) => `• ${l}`)]
      : []),
  ].join("\n");

  const boardIdNum = Number.parseInt(params.boardId, 10);
  const itemIdNum = Number.parseInt(params.itemId, 10);
  const graphqlBoardId = Number.isNaN(boardIdNum) ? params.boardId : boardIdNum;
  const graphqlItemId = Number.isNaN(itemIdNum) ? params.itemId : itemIdNum;

  const mutations: MondayGraphqlMutationEntry[] = [
    {
      operationName: "ClearIntakeUpdateColumns",
      query:
        "mutation ClearIntakeUpdateColumns($boardId: ID!, $itemId: ID!, $columnValues: JSON!) { change_multiple_column_values(board_id: $boardId, item_id: $itemId, column_values: $columnValues) { id name } }",
      variables: {
        boardId: String(graphqlBoardId),
        itemId: String(graphqlItemId),
        columnValues: JSON.stringify(columnValuesObject),
      },
    },
    {
      operationName: "ClearIntakePostItemUpdate",
      query:
        "mutation ClearIntakePostItemUpdate($itemId: ID!, $body: String!) { create_update(item_id: $itemId, body: $body) { id } }",
      variables: {
        itemId: String(graphqlItemId),
        body: summaryUpdateBody,
      },
    },
  ];

  return {
    columnValuesObject,
    summaryUpdateBody,
    mutations,
  };
}

export async function executeMondaySync(params: {
  mondayApiToken?: string;
  webhookUrl?: string;
  boardId: string;
  itemId: string;
  clientName: string;
  clientEntityName: string;
  template: CompiledTemplateSpec;
  slots: PortalSlotState[];
  consolidatedFields: Record<string, string | number | string[] | null>;
}): Promise<MondaySyncReceipt> {
  const built = buildMondaySyncMutations(params);
  let mode: MondaySyncReceipt["mode"] = "dry_run_ready";
  let remoteResponseJson: string | undefined;
  let webhookDelivered = false;
  let syncFailed = false;

  if (params.mondayApiToken && params.mondayApiToken.trim().length > 0) {
    try {
      const results: unknown[] = [];
      let allMutationsOk = true;
      for (const mut of built.mutations) {
        const res = await fetch("https://api.monday.com/v2", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: params.mondayApiToken.trim(),
            "API-Version": "2024-10",
          },
          body: JSON.stringify({
            query: mut.query,
            variables: mut.variables,
          }),
        });
        const json: unknown = await res.json().catch(() => null);
        results.push({ status: res.status, body: json });
        const hasGraphqlErrors = Boolean(
          json &&
            typeof json === "object" &&
            Array.isArray((json as Record<string, unknown>).errors) &&
            ((json as Record<string, unknown>).errors as unknown[]).length > 0,
        );
        if (!res.ok || !json || hasGraphqlErrors) {
          allMutationsOk = false;
          break;
        }
      }
      remoteResponseJson = JSON.stringify(results);
      if (allMutationsOk) {
        mode = "live_api";
      } else {
        syncFailed = true;
      }
    } catch (err) {
      syncFailed = true;
      console.error(
        JSON.stringify({
          message: "monday.com GraphQL API call failed; marking sync as failed for recovery",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  if (params.webhookUrl && /^https:\/\//i.test(params.webhookUrl)) {
    try {
      const whRes = await fetch(params.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "clearintake.packet.verified",
          boardId: params.boardId,
          itemId: params.itemId,
          clientName: params.clientName,
          clientEntityName: params.clientEntityName,
          consolidatedFields: params.consolidatedFields,
          columnValues: built.columnValuesObject,
          summary: built.summaryUpdateBody,
        }),
      });
      webhookDelivered = whRes.ok;
      if (!whRes.ok) syncFailed = true;
    } catch (err) {
      syncFailed = true;
      console.error(
        JSON.stringify({
          message: "Standalone webhook delivery failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  if (syncFailed) {
    throw new Error("External monday.com or webhook synchronization failed.");
  }

  return {
    syncedAt: new Date().toISOString(),
    mode,
    boardId: params.boardId,
    itemId: params.itemId,
    columnValuesUpdated: built.columnValuesObject,
    summaryUpdateBody: built.summaryUpdateBody,
    mutations: built.mutations,
    remoteResponseJson,
    webhookDelivered,
  };
}

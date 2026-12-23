import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { decodeCsv } from "../src/csv";
import { extractCoveredMonths } from "../src/validators";
import type { PortalDocumentRecord } from "../src/types";

declare const __LEDGERS__: Record<string, string>;

describe("UK government monthly payment ledgers", () => {
  it.each([
    ["january", "2026-01", "612402aa1cd6dd0022ce89548a29976e38a3b023e43c1addb8e5994868d08e85"],
    ["february", "2026-02", "756c14008d8a36874e12832cda26ad32579c61f824fc47f530a31dcec6e7f0a5"],
    ["march", "2026-03", "0bb08df6748222cdc0dc6af6915088316635b393173f057f6750a65c32c2456f"],
    ["april", "2025-04", "9a347c44045234bb50fd0d47e06b46282885bebf1999f6c2ebfa6b5cd7ac76a6"],
  ])("preserves %s bytes and detects only the actual payment month", async (name, month, hash) => {
    const bytes = Uint8Array.from(atob(__LEDGERS__[name]!), c => c.charCodeAt(0));
    expect(decodeCsv(bytes.buffer)).toContain("–");
    const workspaceId = "ledger-" + name;
    const stub = env.INTAKE_PORTAL_DO.getByName(workspaceId);
    await stub.setMonthlyTokenCap({ workspaceId, monthlyTokenCap: 1000, simulatedTokensUsed: 1000 });
    const entity = name === "april" ? "HMRC" : "HM Treasury";
    const portal = await stub.createPortal({
      workspaceId, templateId: "tpl_demo_accounting_tax_bank", clientName: entity, clientEntityName: entity,
    });
    const body = new FormData();
    body.set("file", new File([bytes], name + ".csv", { type: "text/csv" }));
    body.set("slotId", "bank_statements");
    const response = await worker.fetch(new Request(`https://example.org/api/v1/portal/${portal.token}/upload`,
      { method: "POST", body }), env, createExecutionContext());
    expect(response.status).toBe(200);
    const { uploadedDocument } = await response.json<{ uploadedDocument: PortalDocumentRecord }>();
    expect(uploadedDocument.contentSha256).toBe(hash);
    expect(uploadedDocument.extracted).toMatchObject({ entityName: entity, coveredMonths: [month] });
    expect(uploadedDocument.verificationStatus).toBe("needs_attention");
  });

  it("never expands a transaction date into a range or falls back to unrelated columns", () => {
    expect(extractCoveredMonths("\nDate,Description\n19-Jan-26,April 2026,extra")).toEqual([]);
    expect(extractCoveredMonths("Date,Description\n2026-01-01 to 2026-12-31,x")).toEqual([]);
    expect(extractCoveredMonths("Date,Description\n31-Feb-26,x\n2026-02-29,y")).toEqual([]);
    expect(extractCoveredMonths("Date,Description\n31/04/2025,x\n01/04/2025,y")).toEqual([]);
    expect(extractCoveredMonths('Date,Description\n"Feb 29, 2024",x\n2026-03-01,y')).toEqual(["2024-02", "2026-03"]);
  });

  it("does not guess ambiguous slash dates or count descriptions", () => {
    expect(extractCoveredMonths("Date,Description\n01/04/2025,May 2025")).toEqual([]);
    expect(extractCoveredMonths("Date,Description\n31/04/2025,May 2025")).toEqual([]);
    expect(extractCoveredMonths("Date,Description\n04/30/2025,May 2025")).toEqual(["2025-04"]);
  });
});

it("rejects workbooks and never treats an unknown CSV column as statement evidence", async () => {
  const workspaceId = "qa-ledger-format";
  const portal = await env.INTAKE_PORTAL_DO.getByName(workspaceId).createPortal({
    workspaceId, templateId: "tpl_demo_accounting_tax_bank", clientName: "Example", clientEntityName: "Example",
  });
  const upload = (filename: string, contentText: string) => worker.fetch(new Request(
    "https://example.org/api/v1/portal/" + portal.token + "/upload", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slotId: "bank_statements", filename, contentText, forceDeterministic: true }),
    }), env, createExecutionContext());
  const workbook = await upload("ledger.xlsx", "PK\x03\x04");
  expect(workbook.status).toBe(415);
  expect(await workbook.text()).toContain("CSV");
  const csv = await upload("ledger.csv", "When,Details\n2026-04-01,May 2026 to September 2026");
  expect(await csv.json()).toMatchObject({ uploadedDocument: { checks: expect.arrayContaining([
    expect.objectContaining({ check: "month_coverage", passed: false, repairHint: expect.objectContaining({
      detectedMonths: [], missingMonths: ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"],
    }) }),
  ]) } });
});

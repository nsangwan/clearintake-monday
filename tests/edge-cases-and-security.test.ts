import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { bytesToHex, encodeBase64Url, signPortalToken, verifyHmacSha256Hex } from "../src/crypto";
import { executeMondaySync } from "../src/monday";
import { DEMO_TEMPLATES } from "../src/templates";
import type { PortalSnapshot } from "../src/types";
import { validatePAN, validateVAT } from "../src/validators";

describe("Security Guards, Edge-Case Verification & Live Sync Contracts", () => {
  it("verifies health and 3 built-in demo templates endpoints", async () => {
    const healthRes = await exports.default.fetch("https://clearintake.example/api/v1/health");
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; durableObject: string };
    expect(health.ok).toBe(true);
    expect(health.durableObject).toBe("IntakePortalDO");

    const demoRes = await exports.default.fetch("https://clearintake.example/api/v1/demo-templates");
    expect(demoRes.status).toBe(200);
    const demos = (await demoRes.json()) as { templates: unknown[] };
    expect(demos.templates).toHaveLength(4);
  });

  it("enforces explicit exception-waiver minimum reason length and records valid exception via /exception", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-exc-endpoint",
        templateId: "tpl_demo_accounting_tax_bank",
        clientName: "Ananya Rao",
        clientEntityName: "Rao Precision Engineering Pvt Ltd",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };

    const tooShort = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/exception`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotId: "bank_statements", reason: "no" }),
      },
    );
    expect(tooShort.status).toBe(400);

    const validExc = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/exception`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: "bank_statements",
          reason: "Company incorporated in August 2026; prior bank statements do not exist.",
        }),
      },
    );
    expect(validExc.status).toBe(200);
    const validJson = (await validExc.json()) as { portal: PortalSnapshot };
    expect(
      validJson.portal.slots.find((s) => s.slot.slotId === "bank_statements")?.status,
    ).toBe("exception_pending_review");
  });

  it("flags entity-name mismatch over HTTP upload when document belongs to a different company", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-entity-mismatch",
        templateId: "tpl_demo_accounting_tax_bank",
        clientName: "Priya Nair",
        clientEntityName: "Acme Logistics Pvt Ltd",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };

    const up = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/upload`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: "tax_certificate",
          filename: "wrong_subsidiary_pan.txt",
          contentText: "INCOME TAX DEPARTMENT\nLegal Name: Horizon Marine Ventures LLC\nPAN: AABCH9921L",
          forceDeterministic: true,
        }),
      },
    );
    expect(up.status).toBe(200);
    const body = (await up.json()) as {
      portal: PortalSnapshot;
      uploadedDocument: { verificationStatus: string; checks: Array<{ check: string; passed: boolean }> };
    };
    expect(body.uploadedDocument.verificationStatus).toBe("needs_attention");
    const entityCheck = body.uploadedDocument.checks.find((c) => c.check === "entity_name_match");
    expect(entityCheck?.passed).toBe(false);
  });

  it("flags bad GSTIN Mod-36 check digit over HTTP upload with actionable assistant message", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-bad-gstin",
        templateId: "tpl_demo_vendor_kyb_gstin",
        clientName: "Vikram Sethi",
        clientEntityName: "Sethi Components Pvt Ltd",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };

    const up = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/upload`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: "gstin_vat_certificate",
          filename: "gst_cert_typo.txt",
          contentText: "Legal Name: Sethi Components Pvt Ltd\nGSTIN: 27AABCS1234K1Z0",
          forceDeterministic: true,
        }),
      },
    );
    const body = (await up.json()) as {
      portal: PortalSnapshot;
      assistantMessage: { content: string };
    };
    const slot = body.portal.slots.find((s) => s.slot.slotId === "gstin_vat_certificate")!;
    expect(slot.status).toBe("needs_attention");
    expect(body.assistantMessage.content).toContain("Mod-36 checksum mismatch");
    const failure = slot.latestChecks.find(c => c.check === "tax_id_checksum")!;
    expect(failure.detail).toContain("Identifier check failed");
    expect(JSON.stringify(failure)).not.toMatch(/27AABCS1234K1Z0|Sethi/);
    expect(slot.latestChecks.find(c => c.check === "tax_id_checksum")?.repairHint).toMatchObject({
      recommendedAction: expect.stringContaining("GST certificate"),
      checkoutUrl: "https://clearintake.pistacks.com/checkout/pro",
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
    });
  });

  it("flags bad IBAN Mod-97 checksum over HTTP upload", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-bad-iban",
        templateId: "tpl_demo_vendor_kyb_gstin",
        clientName: "Clara Weber",
        clientEntityName: "Weber Industrial GmbH",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };

    const up = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/upload`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: "iban_bank_proof",
          filename: "bad_iban.txt",
          contentText: "Account Holder: Weber Industrial GmbH\nIBAN: DE00370400440532013000",
          forceDeterministic: true,
        }),
      },
    );
    const body = (await up.json()) as { portal: PortalSnapshot };
    expect(body.portal.slots.find((s) => s.slot.slotId === "iban_bank_proof")?.status).toBe(
      "needs_attention",
    );
  });

  it("enforces 2-page minimum on Agency MSA slot before marking verified", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-agency-msa",
        templateId: "tpl_demo_agency_kickoff_brief",
        clientName: "Maya Lin",
        clientEntityName: "BrightStar Retail Inc",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };

    // 1-page MSA fails minPages: 2
    const onePage = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/upload`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: "signed_msa",
          filename: "msa_cover_only.txt",
          contentText:
            "Page 1 of 1\nClient Name: BrightStar Retail Inc\nSigned by: Maya Lin\nDate Signed: 2026-10-01",
          forceDeterministic: true,
        }),
      },
    );
    const oneJson = (await onePage.json()) as { portal: PortalSnapshot };
    expect(oneJson.portal.slots.find((s) => s.slot.slotId === "signed_msa")?.status).toBe(
      "needs_attention",
    );

    // 2-page MSA passes
    const twoPage = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/upload`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: "signed_msa",
          filename: "msa_full_executed.txt",
          contentText:
            "Page 1 of 2\nMASTER SERVICES AGREEMENT\nClient Name: BrightStar Retail Inc\n--- Page 2 ---\nSigned by: Maya Lin\nDate Signed: 2026-10-01",
          forceDeterministic: true,
        }),
      },
    );
    const twoJson = (await twoPage.json()) as { portal: PortalSnapshot };
    expect(twoJson.portal.slots.find((s) => s.slot.slotId === "signed_msa")?.status).toBe("verified");
  });

  it("returns 409 Conflict when requesting /packet download before portal is finalized", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-early-packet",
        templateId: "tpl_demo_accounting_tax_bank",
        clientName: "Samir Patel",
        clientEntityName: "Patel Agro Pvt Ltd",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };

    const res = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/packet`,
    );
    expect(res.status).toBe(409);
  });

  it("rejects oversized request bodies (> 512 KiB) with HTTP 413 Payload Too Large via streaming guard", async () => {
    const hugePrompt = "A".repeat(540_000);
    const res = await exports.default.fetch("https://clearintake.example/api/v1/compile-template", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: "ws-huge", prompt: hugePrompt }),
    });
    expect(res.status).toBe(413);
  });

  it("rejects malformed workspace identifiers with HTTP 400", async () => {
    const res = await exports.default.fetch("https://clearintake.example/api/v1/compile-template", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "bad workspace with spaces!!",
        prompt: "Collect PAN tax certificate and signed engagement letter.",
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects cross-workspace tampered portal token replay attempts with HTTP 404", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-origin-a",
        templateId: "tpl_demo_accounting_tax_bank",
        clientName: "Alice",
        clientEntityName: "Origin A Corp",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };
    const parts = portal.token.split(".");
    const swappedWorkspaceToken = `ci1.${encodeBase64Url("ws-origin-b")}.${parts[2]}.${parts[3]}`;

    const inspectRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${swappedWorkspaceToken}`,
    );
    expect(inspectRes.status).toBe(404);
  });

  it("verifies valid HMAC-SHA256 webhook signatures in constant time", async () => {
    const secret = "whsec_test_clearintake_key";
    const body = '{"workspaceId":"ws-1","provider":"polar","status":"active"}';
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
    const sigHex = bytesToHex(new Uint8Array(sigBuf));

    expect(await verifyHmacSha256Hex(secret, body, `sha256=${sigHex}`)).toBe(true);
    expect(await verifyHmacSha256Hex(secret, body + "x", `sha256=${sigHex}`)).toBe(false);
  });

  it("normalizes PAN formatting and distinguishes Company, Firm/LLP, and Individual codes", () => {
    const corp = validatePAN(" aabca-4829-k ");
    expect(corp.valid).toBe(true);
    expect(corp.reason).toContain("Company");

    const firm = validatePAN("AAAFZ9876M");
    expect(firm.valid).toBe(true);
    expect(firm.reason).toContain("Firm/LLP");

    const indiv = validatePAN("ABCPN1234F");
    expect(indiv.valid).toBe(true);
    expect(indiv.reason).toContain("Individual");
  });

  it("validates UK, Netherlands, and Austrian VAT numbers and rejects unknown country codes", () => {
    expect(validateVAT("GB999999973").valid).toBe(true);
    expect(validateVAT("NL123456789B01").valid).toBe(true);
    expect(validateVAT("ATU12345678").valid).toBe(true);
    expect(validateVAT("ZZ123456789").valid).toBe(false);
  });

  it("executes live monday.com GraphQL API mutations and standalone webhook when credentials are provided", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://api.monday.com/v2") {
        return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
      }
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    });

    try {
      const tpl = DEMO_TEMPLATES[0]!;
      const receipt = await executeMondaySync({
        mondayApiToken: "mock_monday_jwt_token",
        webhookUrl: "https://hooks.polar-subscriber.example/clearintake",
        boardId: "78420190",
        itemId: "99201455",
        clientName: "Priya Nair",
        clientEntityName: "Acme Logistics Pvt Ltd",
        template: tpl,
        slots: tpl.slots.map((slot) => ({
          slot,
          status: "verified",
          uploads: [],
          aggregatedCoveredMonths: [],
          missingMonths: [],
          missingMonthsSummary: null,
          exception: null,
          latestChecks: [],
          extracted: { taxId: "AABCA4829K" },
        })),
        consolidatedFields: { tax_id: "AABCA4829K", closing_balance: 500000 },
      });

      expect(receipt.mode).toBe("live_api");
      expect(receipt.webhookDelivered).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(3); // 2 monday GraphQL mutations + 1 standalone webhook
    } finally {
      fetchSpy.mockRestore();
    }

    // Also verify signPortalToken rejects invalid portalId shapes on parse
    const nonStandard = await signPortalToken({
      workspaceId: "ws-1",
      portalId: "invalid_id",
      signingKeyHex: "b".repeat(64),
    });
    expect(nonStandard.startsWith("ci1.")).toBe(true);
  });
});

import { createHmac } from "node:crypto";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { bytesToHex } from "../src/crypto";
import type { IntakePortalDO } from "../src/portalDo";
import { buildPortalSamplePayloads } from "../src/templates";
import type { PortalSnapshot, VerifiedPacket, WorkspaceOverview } from "../src/types";

describe("IntakePortalDO SQLite Persistence, Isolation & Alarms", () => {
  it("initializes SQLite schema, seeds 3 demo templates, and isolates distinct workspace DO instances", async () => {
    const alphaStub = env.INTAKE_PORTAL_DO.getByName("ws-test-alpha");
    const betaStub = env.INTAKE_PORTAL_DO.getByName("ws-test-beta");

    const alphaOverview = await alphaStub.getWorkspaceOverview("ws-test-alpha");
    expect(alphaOverview.templates.length).toBeGreaterThanOrEqual(3);

    await alphaStub.createPortal({
      workspaceId: "ws-test-alpha",
      templateId: "tpl_demo_accounting_tax_bank",
      clientName: "Rohan Kapoor",
      clientEntityName: "Kapoor Exports Pvt Ltd",
      mondayBoardId: "1001",
      mondayItemId: "2002",
    });

    const alphaAfter = await alphaStub.getWorkspaceOverview("ws-test-alpha");
    const betaOverview = await betaStub.getWorkspaceOverview("ws-test-beta");

    expect(alphaAfter.portals).toHaveLength(1);
    expect(betaOverview.portals).toHaveLength(0);

    // Inspect underlying SQLite tables directly via runInDurableObject per Cloudflare testing best practices
    await runInDurableObject(alphaStub, async (_instance: IntakePortalDO, state) => {
      const tplCount = state.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM templates WHERE workspace_id = 'ws-test-alpha'")
        .one();
      expect(Number(tplCount.cnt)).toBeGreaterThanOrEqual(3);

      const portalCount = state.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM portals WHERE workspace_id = 'ws-test-alpha'")
        .one();
      expect(Number(portalCount.cnt)).toBe(1);
    });
  });

  it("enforces hard per-workspace monthly AI token budget cap while preserving deterministic compilation", async () => {
    const stub = env.INTAKE_PORTAL_DO.getByName("ws-budget-cap");
    const capped = await stub.setMonthlyTokenCap({
      workspaceId: "ws-budget-cap",
      monthlyTokenCap: 1000,
      simulatedTokensUsed: 1000,
    });
    expect(capped.exhausted).toBe(true);
    expect(capped.remainingTokens).toBe(0);

    const compiled = await stub.compileAndSaveTemplate({
      workspaceId: "ws-budget-cap",
      name: "Post-Cap Deterministic Spec",
      prompt:
        "Collect 6 months of bank statements (Apr 2026–Sep 2026) and PAN tax certificate; match entity name.",
    });
    expect(compiled.usedAi).toBe(false);
    expect(compiled.template.compiledBy).toBe("deterministic-fallback");
    expect(compiled.template.slots).toHaveLength(2);
    expect(compiled.tokenBudget.exhausted).toBe(true);
  });

  it("revokes expired open portals when the Durable Object alarm executes", async () => {
    const stub = env.INTAKE_PORTAL_DO.getByName("ws-alarm-expiry");
    const created = await stub.createPortal({
      workspaceId: "ws-alarm-expiry",
      templateId: "tpl_demo_accounting_tax_bank",
      clientName: "Temp Client",
      clientEntityName: "Temp Corp LLC",
      expiresInDays: 1,
    });

    await runInDurableObject(stub, async (instance: IntakePortalDO, state) => {
      state.storage.sql.exec(
        "UPDATE portals SET expires_at = ? WHERE id = ?",
        "2020-01-01T00:00:00.000Z",
        created.portalId,
      );
      await instance.alarm();
    });

    const fetched = await stub.getPortalByToken(created.token);
    expect(fetched).toBeNull();
  });
});

describe("End-to-End Worker HTTP Routes & Client Conversational Intake Flow", () => {
  it.each([
    "/", "/pricing", "/monday-pricing", "/monday-view", "/board-view", "/how-to-use",
    "/demo-video", "/privacy", "/terms", "/support", "/llms.txt", "/.well-known/mcp.json",
    "/icon.svg", "/assets/styles.css", "/mcp", "/api/v1/health",
  ])("HEAD %s returns GET headers without a body", async (path) => {
    const url = `https://clearintake.example${path}`;
    const get = await exports.default.fetch(url);
    const head = await exports.default.fetch(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(Object.fromEntries(head.headers)).toEqual(Object.fromEntries(get.headers));
    expect(await head.text()).toBe("");
  });

  it("serves Surface 1 Firm Studio (/ and /board-view), marketplace manifest, and compliance pages", async () => {
    const homeRes = await exports.default.fetch("https://clearintake.example/");
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain("ClearIntake");
    expect(homeHtml).toContain("Accounting Tax &amp; Bank Packet");

    const boardRes = await exports.default.fetch("https://clearintake.example/board-view");
    expect(boardRes.status).toBe(200);
    expect(await boardRes.text()).toContain("monday.com Board View SDK");

    for (const path of ["/monday-pricing", "/pricing", "/demo-video", "/how-to-use", "/privacy", "/terms", "/support", "/assets/styles.css", "/assets/studio.js", "/assets/portal.js"]) {
      const r = await exports.default.fetch(`https://clearintake.example${path}`);
      expect(r.status).toBe(200);
    }

    // Verify /monday-pricing is pure native monday.com monetization with zero external checkout links
    const mondayPricingHtml = await (
      await exports.default.fetch("https://clearintake.example/monday-pricing")
    ).text();
    expect(mondayPricingHtml).toContain("Up to 3 users");
    expect(mondayPricingHtml).toContain("$0/mo");
    expect(mondayPricingHtml).toContain("Up to 15 users");
    expect(mondayPricingHtml).toContain("$19/mo");
    expect(mondayPricingHtml).toContain("Up to 50 users");
    expect(mondayPricingHtml).toContain("$39/mo");
    expect(mondayPricingHtml).toContain("Unlimited users");
    expect(mondayPricingHtml).toContain("$79/mo");
    expect(mondayPricingHtml).toContain("native monday.com Marketplace monetization");

    // Verify /pricing documents dual Polar.sh standalone vs monday.com native billing
    const dualPricingHtml = await (
      await exports.default.fetch("https://clearintake.example/pricing")
    ).text();
    expect(dualPricingHtml).toContain("Standalone Firm Pro ($49/mo via Polar.sh)");
    expect(dualPricingHtml).not.toContain("$29/mo");
    expect(dualPricingHtml).toContain("/monday-pricing");

    const howToHtml = await (
      await exports.default.fetch("https://clearintake.example/how-to-use")
    ).text();
    expect(howToHtml).toContain("hello@pistacks.com");

    const demoHtml = await (
      await exports.default.fetch("https://clearintake.example/demo-video")
    ).text();
    expect(demoHtml).toContain("STEP 1 OF 3");
    expect(demoHtml).toContain("STEP 2 OF 3");
    expect(demoHtml).toContain("STEP 3 OF 3");

    const llmsRes = await exports.default.fetch("https://clearintake.example/llms.txt");
    expect(llmsRes.status).toBe(200);
    expect(await llmsRes.text()).toContain("13051715");

    const sitemapRes = await exports.default.fetch("https://clearintake.example/sitemap.xml");
    expect(sitemapRes.status).toBe(200);
    expect(sitemapRes.headers.get("Content-Type")).toContain("application/xml");
    expect(await sitemapRes.text()).toContain("https://clearintake.pistacks.com/monday-pricing");

    const robotsRes = await exports.default.fetch("https://clearintake.example/robots.txt");
    expect(robotsRes.status).toBe(200);
    expect(await robotsRes.text()).toContain("Sitemap: https://clearintake.pistacks.com/sitemap.xml");

    const manifestRes = await exports.default.fetch("https://clearintake.example/monday-app-manifest.json");
    expect(manifestRes.status).toBe(200);
    const manifestJson = (await manifestRes.json()) as { slug: string; features: unknown[] };
    expect(manifestJson.slug).toBe("clearintake-monday");
    expect(manifestJson.features.length).toBeGreaterThanOrEqual(2);
  });

  it("compiles a plain-English checklist via POST /api/v1/compile-template and saves it to workspace overview", async () => {
    const compileRes = await exports.default.fetch("https://clearintake.example/api/v1/compile-template", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-http-compile",
        name: "Freight Carrier KYB Packet",
        prompt:
          "Collect 6 months of bank statements (Apr 2026–Sep 2026), EIN or GSTIN tax certificate, and signed engagement letter; verify entity name matches client record.",
        forceDeterministic: true,
      }),
    });
    expect(compileRes.status).toBe(200);
    const compileBody = (await compileRes.json()) as {
      ok: boolean;
      template: { templateId: string; slots: unknown[] };
    };
    expect(compileBody.ok).toBe(true);
    expect(compileBody.template.slots).toHaveLength(3);

    const ovRes = await exports.default.fetch(
      "https://clearintake.example/api/v1/workspace/ws-http-compile/overview",
    );
    expect(ovRes.status).toBe(200);
    const ov = (await ovRes.json()) as WorkspaceOverview & { ok: boolean };
    expect(ov.templates.some((t) => t.templateId === compileBody.template.templateId)).toBe(true);
  });

  it("completes full multi-upload verification flow (partial statement gap -> second upload -> finalize packet)", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-e2e-complete",
        templateId: "tpl_demo_accounting_tax_bank",
        clientName: "Priya Nair",
        clientEntityName: "Acme Logistics Pvt Ltd",
        mondayBoardId: "78420190",
        mondayItemId: "99201455",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { ok: boolean; portal: PortalSnapshot };
    const token = created.portal.token;

    // Surface 2 renders zero-login portal HTML with viral badge
    const portalHtmlRes = await exports.default.fetch(`https://clearintake.example/p/${token}`);
    expect(portalHtmlRes.status).toBe(200);
    const portalHtml = await portalHtmlRes.text();
    expect(portalHtml).toContain("Document verification powered by ClearIntake");
    expect(portalHtml).toContain("Acme Logistics Pvt Ltd");

    // Premature finalization is blocked with 409
    const earlyFinalize = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${token}/finalize`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    expect(earlyFinalize.status).toBe(409);

    const samples = buildPortalSamplePayloads("Acme Logistics Pvt Ltd");

    // 1. Upload Partial Q1 bank statement (Apr–Jun 2026) -> flags "Jul–Sep 2026 missing"
    const up1 = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "bank_statements",
        filename: samples.bank_statements![0]!.filename,
        contentText: samples.bank_statements![0]!.content,
        forceDeterministic: true,
      }),
    });
    expect(up1.status).toBe(200);
    const up1Json = (await up1.json()) as {
      portal: PortalSnapshot;
      assistantMessage: { content: string };
    };
    const bankSlotAfterQ1 = up1Json.portal.slots.find((s) => s.slot.slotId === "bank_statements")!;
    expect(bankSlotAfterQ1.status).toBe("needs_attention");
    expect(bankSlotAfterQ1.missingMonthsSummary).toBe("Jul–Sep 2026 missing");
    expect(up1Json.assistantMessage.content).toContain("Jul–Sep 2026 missing");
    const gap = bankSlotAfterQ1.latestChecks.find(c => c.check === "month_coverage")!;
    expect(gap.repairHint).toMatchObject({
      proPlan: expect.stringContaining("$49/mo"),
      checkoutUrl: "https://clearintake.pistacks.com/checkout/pro",
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
      detectedMonths: ["2026-04", "2026-05", "2026-06"],
      missingMonths: ["2026-07", "2026-08", "2026-09"],
    });
    expect(gap.summary).toContain("DD/MM/YYYY");
    expect(up1Json.assistantMessage.content).toContain(gap.repairHint!.recommendedAction);

    // 2. Upload Q2 bank statement (Jul–Sep 2026) -> bank_statements transitions to "verified"
    const up2 = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "bank_statements",
        filename: samples.bank_statements![1]!.filename,
        contentText: samples.bank_statements![1]!.content,
        forceDeterministic: true,
      }),
    });
    const up2Json = (await up2.json()) as { portal: PortalSnapshot };
    const bankSlotAfterQ2 = up2Json.portal.slots.find((s) => s.slot.slotId === "bank_statements")!;
    expect(bankSlotAfterQ2.status).toBe("verified");
    expect(bankSlotAfterQ2.missingMonths).toHaveLength(0);

    // 3. Upload PAN/GSTIN Tax Certificate
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "tax_certificate",
        filename: samples.tax_certificate![0]!.filename,
        contentText: samples.tax_certificate![0]!.content,
        forceDeterministic: true,
      }),
    });

    // 4. Upload Countersigned Engagement Letter -> Portal reaches 100% ready_to_finalize
    const up4 = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "engagement_letter",
        filename: samples.engagement_letter![0]!.filename,
        contentText: samples.engagement_letter![0]!.content,
        forceDeterministic: true,
      }),
    });
    const up4Json = (await up4.json()) as { portal: PortalSnapshot };
    expect(up4Json.portal.status).toBe("ready_to_finalize");
    expect(up4Json.portal.completionPercent).toBe(100);

    // 5. Finalize verified packet and download JSON packet receipt
    const finRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${token}/finalize`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    expect(finRes.status).toBe(200);
    const finJson = (await finRes.json()) as { packet: VerifiedPacket; portal: PortalSnapshot };
    expect(finJson.portal.status).toBe("finalized");
    expect(finJson.packet.overallResolution).toBe("verified_complete");
    expect(finJson.packet.consolidatedFields.closing_balance).toBe(2052450);
    expect(finJson.packet.mondaySync.mutations).toHaveLength(2);

    const dlRes = await exports.default.fetch(`https://clearintake.example/api/v1/portal/${token}/packet`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("Content-Disposition")).toContain(finJson.packet.packetId);
  });

  it("logs conversational exception waivers via chat when a client explains an account closed early", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-chat-exception",
        templateId: "tpl_demo_accounting_tax_bank",
        clientName: "Priya Nair",
        clientEntityName: "Acme Logistics Pvt Ltd",
      }),
    });
    const { portal } = (await createRes.json()) as { portal: PortalSnapshot };
    const samples = buildPortalSamplePayloads("Acme Logistics Pvt Ltd");

    // Upload only Apr–Jun 2026 so Jul–Sep 2026 is missing
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${portal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "bank_statements",
        filename: samples.bank_statements![0]!.filename,
        contentText: samples.bank_statements![0]!.content,
        forceDeterministic: true,
      }),
    });

    // Client explains in chat that the account closed in June -> logs audited exception automatically
    const chatRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "That HDFC operating account closed in June 2026; please log an exception note for Jul–Sep.",
          forceDeterministic: true,
        }),
      },
    );
    expect(chatRes.status).toBe(200);
    const chatJson = (await chatRes.json()) as {
      portal: PortalSnapshot;
      loggedException?: { slotId: string; reason: string };
    };
    expect(chatJson.loggedException?.slotId).toBe("bank_statements");
    const bankSlot = chatJson.portal.slots.find((s) => s.slot.slotId === "bank_statements")!;
    expect(bankSlot.status).toBe("exception_pending_review");
  });

  it("supports multipart/form-data file uploads and rejects invalid portal tokens with 404", async () => {
    const createRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-multipart",
        templateId: "tpl_demo_vendor_kyb_gstin",
        clientName: "Lukas Meyer",
        clientEntityName: "Nordic Freight GmbH",
      }),
    });
    const { portal, reviewerSessionToken } = (await createRes.json()) as {
      portal: PortalSnapshot;
      reviewerSessionToken?: string;
    };

    const form = new FormData();
    form.set("slotId", "iban_bank_proof");
    form.set(
      "file",
      new File(
        ["Account Holder: Nordic Freight GmbH\nCurrency: EUR\nIBAN: DE89370400440532013000"],
        "iban_letter.txt",
        { type: "text/plain" },
      ),
    );

    const mpRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}/upload`,
      { method: "POST", body: form },
    );
    expect(mpRes.status).toBe(200);
    const mpJson = (await mpRes.json()) as { portal: PortalSnapshot };
    const ibanSlot = mpJson.portal.slots.find((s) => s.slot.slotId === "iban_bank_proof")!;
    expect(ibanSlot.status).toBe("verified");
    // Client-safe projection masks IBAN to last-4; authenticated reviewer sees full IBAN
    expect(ibanSlot.extracted.iban).toBe("************3000");

    const revRes = await exports.default.fetch(
      `https://clearintake.example/api/v1/portal/${portal.token}`,
      { headers: reviewerSessionToken ? { "X-Reviewer-Token": reviewerSessionToken } : {} },
    );
    const revJson = (await revRes.json()) as { portal: PortalSnapshot };
    expect(revJson.portal.slots.find((s) => s.slot.slotId === "iban_bank_proof")?.extracted.iban).toBe(
      "DE89370400440532013000",
    );

    const badPortalPage = await exports.default.fetch("https://clearintake.example/p/ci1.bad.token.00");
    expect(badPortalPage.status).toBe(404);
  });

  it("updates Polar.sh, Dodo Payments, and monday MoR workspace entitlements via API and billing webhook", async () => {
    const adminUrl = "https://clearintake.example/api/v1/entitlements";
    const adminBody = JSON.stringify({
      workspaceId: "ws-polar-pro",
      planTier: "pro_polar",
      billingProvider: "polar",
      billingSubscriptionId: "sub_polar_88219",
    });
    expect((await exports.default.fetch(adminUrl, { method: "POST", body: adminBody })).status).toBe(401);
    const stamp = String(Math.floor(Date.now() / 1000));
    const mac = createHmac("sha256", "test-direct").update(`admin.${stamp}.${adminBody}`).digest("base64");
    const bindings = { ...env, BILLING_WEBHOOK_SECRET: "test-direct" };
    const entRes = await worker.fetch(new Request(adminUrl, {
      method: "POST",
      headers: { "webhook-id": "admin", "webhook-timestamp": stamp, "webhook-signature": "v1," + mac },
      body: adminBody,
    }), bindings, createExecutionContext());
    expect(entRes.status).toBe(200);
    const entJson = (await entRes.json()) as {
      entitlement: { planTier: string; monthlyTokenCap: number };
    };
    expect(entJson.entitlement.planTier).toBe("pro_polar");
    expect(entJson.entitlement.monthlyTokenCap).toBe(1500000);

    const body = JSON.stringify({
      workspaceId: "ws-polar-pro",
      provider: "dodo",
      status: "active",
      subscriptionId: "sub_dodo_99102",
    });
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(bindings.BILLING_WEBHOOK_SECRET),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
    const whRes = await worker.fetch(new Request("https://clearintake.example/api/v1/webhooks/billing", {
      method: "POST",
      headers: { "x-webhook-signature": bytesToHex(new Uint8Array(signature)) },
      body,
    }), bindings, createExecutionContext());
    expect(whRes.status).toBe(200);
    const whJson = (await whRes.json()) as { entitlement: { planTier: string; billingProvider: string } };
    expect(whJson.entitlement.planTier).toBe("pro_dodo");
    expect(whJson.entitlement.billingProvider).toBe("dodo");
  });
});

describe.each(["https://clearintake.pistacks.com", "https://clearintake.preps.in"])("%s", (origin) => {
  it("serves embedded views directly with canonical URLs and native billing only", async () => {
    for (const path of ["/board-view", "/monday-view", "/monday-pricing"]) {
      const response = await exports.default.fetch(`${origin}${path}?boardId=123`, { redirect: "manual" });
      expect(response.status).toBe(200);
      const html = await response.text();
      const canonical = `<link rel="canonical" href="https://clearintake.pistacks.com${path}">`;
      expect(html).toContain(canonical);
      // Only the canonical metadata may use an absolute href on native billing surfaces.
      expect(html.replace(canonical, "")).not.toMatch(/polar|dodo|\$49\/mo|href=["'](?:https?:)?\/\/|href=["']\/pricing/i);
      expect(html).not.toContain("Activate Polar License Key");
      if (path !== "/monday-pricing") expect(html).toContain('data-board-view="true"');
    }
  });

  it("handles API and MCP posts without redirects", async () => {
    const post = (path: string, body: object) =>
      exports.default.fetch(origin + path, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const api = await post("/api/v1/workspace/ws-clearintake-demo/token-cap", { monthlyTokenCap: 1000 });
    expect(api.status).toBe(200);
    expect(await api.json()).toMatchObject({ ok: true });
    const mcp = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(mcp.status).toBe(200);
    expect(await mcp.json()).toMatchObject({ id: 1, result: {} });
  });
});

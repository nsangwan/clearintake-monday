import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import {
  buildSlotProCardModel,
  buildUpgradeClickPayload,
  emitUpgradeClickBeacon,
  INTENT_API_PATH,
  PRO_DELIVERABLES,
  renderSlotProDeliverableCardHtml,
} from "../src/proDeliverables";
import { buildPortalSamplePayloads } from "../src/templates";
import type { PortalSnapshot } from "../src/types";

describe("Contextual ClearIntake Pro Deliverables & Post-Verify Conversion CTA", () => {
  it("renders contextual Pro deliverable cards for month-coverage gaps, Tax ID/IBAN checksum errors, and clean passes", () => {
    const gapModel = buildSlotProCardModel({
      status: "needs_attention",
      missingMonthsSummary: "Jul 2026 missing",
      aggregatedCoveredMonths: ["2026-04", "2026-05", "2026-06", "2026-08", "2026-09"],
      slot: {
        title: "6-Month Operating Bank Statements",
        monthCoverage: {
          requiredMonths: ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"],
        },
      },
      uploads: [
        {
          checks: [
            {
              check: "month_coverage",
              passed: false,
              summary: "Verified Apr–Jun 2026 and Aug–Sep 2026 (5/6 months), but Jul 2026 missing.",
            },
          ],
        },
      ],
    });
    expect(gapModel.trigger).toBe("month_coverage_gap");
    expect(gapModel.summary).toContain("5/6 months covered (Jul 2026 missing)");
    expect(gapModel.deliverables).toEqual([...PRO_DELIVERABLES]);

    const gapHtml = renderSlotProDeliverableCardHtml({
      status: "needs_attention",
      missingMonthsSummary: "Jul 2026 missing",
      aggregatedCoveredMonths: ["2026-04", "2026-05", "2026-06", "2026-08", "2026-09"],
      slot: {
        title: "6-Month Operating Bank Statements",
        monthCoverage: {
          requiredMonths: ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"],
        },
      },
      uploads: [],
    });
    expect(gapHtml).toContain('data-pro-trigger="month_coverage_gap"');
    expect(gapHtml).toContain('data-upgrade-cta="post-verify-result"');
    expect(gapHtml).toContain('href="/checkout/pro"');
    expect(gapHtml).toContain("($49/mo)");
    expect(gapHtml).toContain('<details class="price-feedback">');
    expect(gapHtml).toContain("Need a lower price? Tell us what's fair.");
    expect(gapHtml).toContain("chases missing months automatically until 100% covered");
    expect(gapHtml).toContain("Automated GSTIN Mod-36, PAN, and IBAN checksum gates");
    expect(gapHtml).toContain("https://clearintake.pistacks.com/mcp");

    const mondayModel = buildSlotProCardModel(
      {
        status: "verified",
        missingMonthsSummary: null,
        aggregatedCoveredMonths: [],
        slot: { title: "GSTIN Registration Certificate" },
        uploads: [],
      },
      "/monday-pricing",
    );
    expect(mondayModel.ctaHref).toBe("/monday-pricing");
    expect(mondayModel.ctaText).not.toContain("$49/mo");

    const checksumHtml = renderSlotProDeliverableCardHtml({
      status: "needs_attention",
      missingMonthsSummary: null,
      aggregatedCoveredMonths: [],
      slot: { title: "GSTIN Registration Certificate" },
      uploads: [
        {
          checks: [
            {
              check: "tax_id_checksum",
              passed: false,
              summary: "GSTIN validation failed for '27AABCS1234K1Z0': GSTIN Mod-36 checksum mismatch.",
            },
          ],
        },
      ],
    });
    expect(checksumHtml).toContain('data-pro-trigger="checksum_error"');
    expect(checksumHtml).toContain("Mod-36 checksum mismatch");
    expect(checksumHtml).toContain('data-upgrade-cta="post-verify-result"');
  });

  it("surfaces ClearIntake Pro card inside post-verify output on /p/:token for month-coverage gaps, GSTIN/IBAN errors, and finalized packets", async () => {
    // 1. Month-coverage gap (5/6 months, Jul 2026 missing)
    const createBankRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-pro-month-gap",
        templateId: "tpl_demo_accounting_tax_bank",
        clientName: "Priya Nair",
        clientEntityName: "Acme Logistics Pvt Ltd",
      }),
    });
    const { portal: bankPortal } = (await createBankRes.json()) as { portal: PortalSnapshot };

    // Before verification runs, no Pro card is injected into pending slot findings
    const beforeHtml = await (
      await exports.default.fetch(`https://clearintake.example/p/${bankPortal.token}`)
    ).text();
    expect(beforeHtml).not.toContain('data-pro-card="true"');

    // Upload 5 of 6 months (missing Jul 2026)
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${bankPortal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "bank_statements",
        filename: "missing_july_statement.txt",
        contentText: [
          "Account Holder: Acme Logistics Pvt Ltd",
          "Statement Period: Apr 2026 to Jun 2026",
          "2026-08-15 Transfer In +INR 120,000.00",
          "2026-09-30 Closing Balance: INR 18,40,000.00",
        ].join("\n"),
        forceDeterministic: true,
      }),
    });

    const gapPortalHtml = await (
      await exports.default.fetch(`https://clearintake.example/p/${bankPortal.token}`)
    ).text();
    expect(gapPortalHtml).toContain('data-pro-trigger="month_coverage_gap"');
    expect(gapPortalHtml).toContain("5/6 months covered (Jul 2026 missing)");
    expect(gapPortalHtml).toContain("chases missing months automatically until 100% covered");
    expect(gapPortalHtml).toContain("https://clearintake.pistacks.com/mcp");
    expect(gapPortalHtml).toContain('data-upgrade-cta="post-verify-result"');
    expect(gapPortalHtml).toContain('href="/checkout/pro"');
    expect(gapPortalHtml).toContain("($49/mo)");

    // 2. GSTIN Mod-36 checksum mismatch & IBAN Mod-97 checksum mismatch
    const createKybRes = await exports.default.fetch("https://clearintake.example/api/v1/portals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: "ws-pro-checksum",
        templateId: "tpl_demo_vendor_kyb_gstin",
        clientName: "Vikram Sethi",
        clientEntityName: "Sethi Components Pvt Ltd",
      }),
    });
    const { portal: kybPortal } = (await createKybRes.json()) as { portal: PortalSnapshot };

    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${kybPortal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "gstin_vat_certificate",
        filename: "bad_gstin_cert.txt",
        contentText: "Legal Name: Sethi Components Pvt Ltd\nGSTIN: 27AABCS1234K1Z0",
        forceDeterministic: true,
      }),
    });

    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${kybPortal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "iban_bank_proof",
        filename: "bad_iban_letter.txt",
        contentText: "Account Holder: Sethi Components Pvt Ltd\nIBAN: DE00370400440532013000",
        forceDeterministic: true,
      }),
    });

    const kybHtml = await (
      await exports.default.fetch(`https://clearintake.example/p/${kybPortal.token}`)
    ).text();
    expect(kybHtml).toContain('data-pro-trigger="checksum_error"');
    expect(kybHtml).toContain("Mod-36 checksum mismatch");
    expect(kybHtml).toContain("Mod-97 checksum failed");
    expect(kybHtml).toContain("Automated GSTIN Mod-36, PAN, and IBAN checksum gates");

    // 3. Complete remaining slots on bankPortal and finalize -> packet_finalized card appears
    const samples = buildPortalSamplePayloads("Acme Logistics Pvt Ltd");
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${bankPortal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "bank_statements",
        filename: samples.bank_statements![1]!.filename,
        contentText: samples.bank_statements![1]!.content,
        forceDeterministic: true,
      }),
    });
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${bankPortal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "tax_certificate",
        filename: samples.tax_certificate![0]!.filename,
        contentText: samples.tax_certificate![0]!.content,
        forceDeterministic: true,
      }),
    });
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${bankPortal.token}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slotId: "engagement_letter",
        filename: samples.engagement_letter![0]!.filename,
        contentText: samples.engagement_letter![0]!.content,
        forceDeterministic: true,
      }),
    });
    await exports.default.fetch(`https://clearintake.example/api/v1/portal/${bankPortal.token}/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });

    const finalizedHtml = await (
      await exports.default.fetch(`https://clearintake.example/p/${bankPortal.token}`)
    ).text();
    expect(finalizedHtml).toContain('data-pro-trigger="packet_finalized"');
    expect(finalizedHtml).toContain('data-pro-trigger="verification_passed"');
    expect(finalizedHtml).toContain('href="/checkout/pro"');
    expect(finalizedHtml).toContain("($49/mo)");

    // Required statement months are surfaced clearly before file selection
    const noticeIdx = finalizedHtml.indexOf("Before you upload — required statement months");
    const fileInputIdx = finalizedHtml.indexOf('type="file"');
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(fileInputIdx).toBeGreaterThan(noticeIdx);
    expect(finalizedHtml.toLowerCase()).not.toContain("deterministic");
  });

  it("emits upgrade_click solely via POST /api/v1/intent (zero double-counting with sendBeacon) and bundles tracking in client assets", async () => {
    expect(buildUpgradeClickPayload("post-verify-result", "pro")).toEqual({
      action: "upgrade_click",
      source: "post-verify-result",
      tier: "pro",
    });

    // Verify sendBeacon is NOT called even when navigator.sendBeacon exists (single POST /api/v1/intent only)
    const beaconCalls: Array<{ url: string; blob: Blob }> = [];
    vi.stubGlobal("navigator", {
      sendBeacon: (url: string, data: Blob) => {
        beaconCalls.push({ url, blob: data });
        return true;
      },
    });
    const fetchCalls: Array<{ url: string; body: string; keepalive?: boolean }> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const keepalive = (init as (RequestInit & { keepalive?: boolean }) | undefined)?.keepalive;
      fetchCalls.push({ url, body: String(init?.body ?? ""), keepalive });
      return new Response(JSON.stringify({ ok: true, recorded: true }), { status: 200 });
    });
    try {
      emitUpgradeClickBeacon("post-verify-result", "pro");
      expect(beaconCalls).toHaveLength(0);
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]!.url).toBe(INTENT_API_PATH);
      expect(fetchCalls[0]!.keepalive).toBe(true);
      expect(JSON.parse(fetchCalls[0]!.body)).toEqual({
        action: "upgrade_click",
        source: "post-verify-result",
        tier: "pro",
      });
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllGlobals();
    }

    // Verify compiled browser bundles and CSS contain the /api/v1/intent & card implementation (no direct beacon POST)
    const portalJs = await (await exports.default.fetch("https://clearintake.example/assets/portal.js")).text();
    expect(portalJs).toContain("/api/v1/intent");
    expect(portalJs).toContain("upgrade_click");
    expect(portalJs).toContain("post-verify-result");

    const studioJs = await (await exports.default.fetch("https://clearintake.example/assets/studio.js")).text();
    expect(studioJs).toContain("/api/v1/intent");
    expect(studioJs).toContain("/api/v1/config");
    expect(studioJs).toContain("/api/v1/lead");
    expect(studioJs).toContain("upgrade_click");
    expect(studioJs).toContain("/monday-pricing");

    const stylesCss = await (await exports.default.fetch("https://clearintake.example/assets/styles.css")).text();
    expect(stylesCss).toContain(".pro-deliverable-card");
    expect(stylesCss).toContain(".pro-upgrade-cta");
    expect(stylesCss).toContain(".checkout-success-banner");
  });
});

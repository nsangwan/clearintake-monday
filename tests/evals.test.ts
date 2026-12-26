import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_TOOLS_CATALOG } from "../src/mcp";
import worker, { verificationDetail } from "../src/index";
import { capture, samplePortal, seeded } from "../src/evals";
import { buildPortalSamplePayloads, DEMO_TEMPLATES } from "../src/templates";
import type { PortalDocumentRecord, PortalSnapshot } from "../src/types";
import { renderPricingPage, renderStudioPage } from "../src/ui/pages";

const origin = "https://clearintake.pistacks.com";
const endpoint = "https://ops.pistacks.com/v1/evals/";
const bindings = { ...env, OPS_EVAL_INGEST_TOKEN: "unit-only" };
const mockOps = () => vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 202 }));
afterEach(() => { vi.restoreAllMocks(); });

async function send(path: string, body?: string, headers = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + path, {
    method: body === undefined ? "GET" : "POST", body, headers: { "Content-Type": "application/json", ...headers },
  }), bindings, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("price feedback", () => {
  it.each([ [undefined, 405], ["", 400], ["{", 400], ["{}", 400], ["[]", 400],
    ['{"note":"   "}', 400], ['{"email":"bad","note":"x"}', 400],
    ['{"app":"other","note":"x"}', 400], ["x".repeat(8193), 413],
  ] as const)("rejects invalid request %#", async (body, status) => {
    const ops = mockOps();
    expect((await send("/api/price-feedback", body)).status).toBe(status);
    expect(ops).not.toHaveBeenCalled();
  });

  it.each(["", "buyer@example.org"])("submits only feedback with optional address %s", async email => {
    const ops = mockOps();
    expect((await send("/api/price-feedback", JSON.stringify({ email, note: " $25 " }))).status).toBe(202);
    expect(ops).toHaveBeenCalledTimes(1);
    expect(ops).toHaveBeenCalledWith(endpoint + "price-feedback", expect.objectContaining({
      method: "POST", redirect: "manual", headers: expect.objectContaining({ Authorization: "Bearer unit-only" }),
      body: JSON.stringify({ app: "clearintake-monday", email: email || "anonymous@clearintake.invalid", targetPrice: "", note: "$25" }),
    }));
  });

  it.each([null, "https://buy.polar.sh/test"])("places feedback after the active checkout or Wise button", polarCheckoutUrl => {
    for (const page of [renderPricingPage({ polarCheckoutUrl }), renderStudioPage("/", { polarCheckoutUrl })]) {
      expect(page).toMatch(polarCheckoutUrl ? /via Polar[^<]*<\/a>\s*<details class="price-feedback">/ :
        /Request Wise B2B Invoice [^<]*<\/(?:a|button)>\s*<details class="price-feedback">/);
      expect(page).toContain("Need a lower price? Tell us what's fair.");
      expect(page).toContain("30 days");
    }
  });
});

describe("real runs", () => {
  it("sends only fixed keys and aggregates for successful MCP verification", async () => {
    const ops = mockOps();
    const res = await send("/mcp", JSON.stringify({ jsonrpc: "2.0", id: "customer@example.org", method: "tools/call",
      params: { name: "verify_business_identifiers", arguments: { identifier: "ABCPE1234F", documentText: "Private upload sk_secret" } } }));
    expect(await res.json()).toHaveProperty("result.isError", false);
    const calls = ops.mock.calls.filter(([url]) => url === endpoint + "real-runs");
    expect(calls).toHaveLength(1);
    const init = calls[0][1]!;
    expect(init.headers).toMatchObject({ Authorization: "Bearer unit-only" });
    expect(String(init.body).length).toBeLessThan(65536);
    expect(JSON.parse(String(init.body))).toEqual({
      app: "clearintake-monday", runId: expect.stringMatching(/^[0-9a-f-]{36}$/), route: "/mcp",
      inputPayload: { action: "verify_business_identifiers", itemCount: 1 },
      outputPayload: { passed: true, findingCount: 0 },
    });
  });

  it("filters seeded prompts, sample documents and catalog examples", async () => {
    const ops = mockOps();
    expect(seeded("firm", DEMO_TEMPLATES[0].sourcePrompt)).toBe(true);
    expect(seeded("ws-clearintake-demo", "custom")).toBe(true);
    const sample = buildPortalSamplePayloads("Client").bank_statements[0];
    expect(samplePortal({ workspaceId: "firm", template: { templateId: "tpl_custom", sourcePrompt: "custom" },
      clientEntityName: "Client", slots: [{ uploads: [{ originalFilename: "renamed", contentPreview: sample.content.slice(0, 320) }] }],
    } as PortalSnapshot)).toBe(true);
    await send("/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "verify_business_identifiers", arguments: { identifier: "27AABCU9603R1ZN" } } }));
    expect(ops.mock.calls.some(([url]) => url === endpoint + "real-runs")).toBe(false);
  });

  it("distinguishes real statements from fixtures with the same reporting window", async () => {
    const ops = mockOps();
    const params = { requiredStartMonth: "2026-04", requiredMonthsCount: 6,
      statements: [{ label: "Quarterly ledger", startDate: "2026-04-01", endDate: "2026-09-30" }] };
    for (const args of [...MCP_TOOLS_CATALOG[1].inputSchema.examples, { ...params, seed: true },
      { ...params, replay: true }, { ...params, _meta: { sample: true } }, params]) {
      const response = await send("/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "verify_statement_month_coverage", arguments: args } }));
      expect(await response.json()).toHaveProperty("result.isError", false);
    }
    expect(ops.mock.calls.filter(([url]) => url === endpoint + "real-runs")).toHaveLength(1);
  });

  it("skips explicitly marked REST requests with custom inputs", async () => {
    const ops = mockOps();
    const response = await send("/api/v1/compile-template", JSON.stringify({
      workspaceId: "firm-custom", prompt: "Please verify a bank statement", forceDeterministic: true, sample: true,
    }));
    expect(response.status).toBe(200);
    expect(ops.mock.calls.some(([url]) => url === endpoint + "real-runs")).toBe(false);
  });

  it("skips QA, previews, bots, internal and sample traffic", async () => {
    const ops = mockOps();
    const ctx = createExecutionContext();
    for (const url of [origin + "?qa=1", origin + "?internal=1", "https://preview.workers.dev", origin + "?sample=1"]) {
      capture(ctx, new Request(url), "unit-only", { action: "upload", itemCount: 1 });
    }
    for (const [name, value] of [["referer", origin + "/?qa=1"], ["purpose", "preview"], ["user-agent", "Googlebot"],
      ["X-PiStack-Sample", "true"], ["x-pistack-internal", "1"]]) {
      capture(ctx, new Request(origin, { headers: { [name]: value } }), "unit-only", { action: "upload", itemCount: 1 });
    }
    await waitOnExecutionContext(ctx);
    expect(ops).not.toHaveBeenCalled();
  });

  it("isolates Ops failures in waitUntil", async () => {
    mockOps().mockRejectedValue(new Error("offline"));
    const waitUntil = vi.fn();
    capture({ waitUntil } as unknown as ExecutionContext, new Request(origin), "unit-only", { action: "upload", itemCount: 1 });
    expect(waitUntil).toHaveBeenCalledOnce();
    await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
  });
});

describe("funnel attribution", () => {
  const headers = { "User-Agent": "Mozilla/5.0", "CF-Connecting-IP": "192.0.2.45" };
  function events(ops: ReturnType<typeof mockOps>) {
    return ops.mock.calls.filter(([url]) => url === "https://ops.pistacks.com/v1/ingest")
      .map(([, init]) => JSON.parse(String(init?.body))).filter(e => e.kind === "funnel");
  }

  it("carries only known clients from initialize across discovery and both tools", async () => {
    const ops = mockOps();
    const rpc = (method: string, params: unknown, extra = {}) =>
      send("/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), { ...headers, ...extra });
    const init = await rpc("initialize", { clientInfo: { name: "Cursor" } });
    const session = init.headers.get("Mcp-Session-Id")!;
    expect(session).toBeTruthy();
    const discovery = ["tools/list", "resources/list", "prompts/list", "ping"];
    for (const method of discovery) {
      const res = await rpc(method, {}, { "Mcp-Session-Id": session });
      expect(await res.json()).toHaveProperty("result._meta.upgrade");
    }
    expect(events(ops)).toMatchObject(["initialize", ...discovery].map(toolName => ({
      stage: "mcp_call", toolName, clientInfo: { name: "cursor" },
    })));
    ops.mockClear();
    const tool = { name: "verify_business_identifiers", arguments: { identifier: "27AABCU9603R1ZN" } };
    await rpc("tools/call", tool, { "Mcp-Session-Id": session, "User-Agent": "python-httpx/0.28" });
    await rpc("tools/call", { ...tool, clientInfo: { name: "private@example.com" } });
    await rpc("tools/call", { name: "verify_statement_month_coverage", clientInfo: { name: "codex" },
      arguments: { requiredStartMonth: "2026-01", requiredMonthsCount: 1, statements: ["2026-01"] } });
    const calls = events(ops).filter(e => e.stage === "mcp_call");
    expect(calls).toMatchObject([
      { stage: "mcp_call", clientInfo: { name: "cursor" }, isBot: false, toolName: tool.name, ipHash: expect.stringMatching(/^[a-f0-9]{16}$/) },
      { stage: "mcp_call", clientInfo: { name: "unknown" }, toolName: tool.name, ipHash: calls[0].ipHash },
      { stage: "mcp_call", clientInfo: { name: "codex" }, toolName: "verify_statement_month_coverage" },
    ]);
    expect(JSON.stringify(calls)).not.toMatch(/private@|192\.0\.2|27AABCU|arguments/);
  });

  it("keys successful MCP retries without sending identifiers or counting bots, samples or failures", async () => {
    const ops = mockOps();
    const verify = (identifier: string, extra = {}, sample = false) => send("/mcp", JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "verify_business_identifiers", arguments: { identifier, sample } },
    }), { ...headers, ...extra });
    await verify("ABCPE1234F", { "User-Agent": "Googlebot" });
    await verify("ABCPE1234F", {}, true);
    await verify("12-3456789");
    await verify("27AABCU9603R1ZM");
    await verify("ABCPE1234F");
    await verify("abcpe1234f");
    await verify("ABCPE1235F");
    const successes = ops.mock.calls.filter(([url, init]) =>
      url === "https://ops.pistacks.com/v1/ingest" && JSON.parse(String(init?.body)).stage === "own_data_success");
    expect(successes).toHaveLength(3);
    const keys = successes.map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
    expect(keys[0]).toMatch(/^[a-f0-9]+$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(JSON.stringify(successes)).not.toMatch(/ABCPE/i);
  });

  it("routes the board shortcut to the embedded studio", async () => {
    const res = await send("/api/v1/board");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(origin + "/board-view");
    expect((await send("/board-view")).status).toBe(200);
  });

  it("excludes wrong-holder months and verifies concurrent complementary statements once", async () => {
    const ops = mockOps();
    const created = await send("/api/v1/portals", JSON.stringify({
      workspaceId: "firm-concurrent", templateId: "tpl_demo_accounting_tax_bank", clientEntityName: "River Consulting Ltd",
    }), headers);
    const { portal } = await created.json() as { portal: PortalSnapshot };
    const upload = async (period: string, holder = "River Consulting Ltd") => {
      const res = await send("/api/v1/portal/" + portal.token + "/upload", JSON.stringify({
        slotId: "bank_statements", filename: "statement.txt", forceDeterministic: true,
        contentText: "Account Holder: " + holder + "\nStatement Period: " + period + "\nClosing Balance: USD 100.00",
      }), headers);
      return res.json<{ uploadedDocument: PortalDocumentRecord; portal: PortalSnapshot }>();
    };
    const wrong = await upload("Apr 2026 - Sept 2026", "Unrelated Industries Inc");
    expect(wrong.portal.slots.find(s => s.slot.slotId === "bank_statements")?.aggregatedCoveredMonths).toEqual([]);
    const results = await Promise.all([upload("Apr 2026 - Jun 2026"), upload("Jul 2026 - Sept 2026")]);
    expect(results.map(r => r.uploadedDocument.verificationStatus).sort()).toEqual(["needs_attention", "verified"]);
    expect(events(ops).filter(e => e.stage === "own_data_success")).toHaveLength(1);
  });

  it("reports only month evidence, excludes samples and counts the real repair once", async () => {
    const ops = mockOps();
    const created = await send("/api/v1/portals", JSON.stringify({
      workspaceId: "firm-statement", templateId: "tpl_demo_accounting_tax_bank", clientEntityName: "River Consulting Ltd",
    }), headers);
    const { portal } = await created.json() as { portal: PortalSnapshot };
    const path = "/api/v1/portal/" + portal.token + "/upload";
    const upload = (period: string, extra = {}) => send(path, JSON.stringify({
      slotId: "bank_statements", filename: "private-12345678.txt", forceDeterministic: true,
      contentText: "Account Holder: River Consulting Ltd\nStatement Period: " + period + "\nClosing Balance: USD 87432.10",
    }), { ...headers, ...extra });
    const start = "Apr. 01 - Jun. 30, 2026";
    const end = "Jul. 01 - Sept. 30, 2026";
    ops.mockClear();
    const partial = await upload(start);
    const gap = (await partial.json<{ uploadedDocument: PortalDocumentRecord }>()).uploadedDocument;
    expect(gap.verificationStatus).toBe("needs_attention");
    const check = gap.checks.find(c => c.check === "month_coverage")!;
    expect(check.summary).toContain("Still missing across uploads: 2026-07, 2026-08, 2026-09");
    const detail = "Detected in file 2026-04,2026-05,2026-06 / prior only none / required 2026-04,2026-05,2026-06,2026-07,2026-08,2026-09 / missing 2026-07,2026-08,2026-09";
    const friction = () => ops.mock.calls.filter(([url]) => url === "https://ops.pistacks.com/v1/ingest")
      .map(([, init]) => JSON.parse(String(init?.body))).filter(e => e.kind === "friction");
    expect(friction()).toMatchObject([{ rule: "month_coverage:bank_statements", message: detail }]);
    expect(JSON.stringify(friction())).not.toMatch(/River|12345678|87432|\.ci1/);
    check.repairHint!.detectedMonths!.push("River", "2026-13", "2026-07-01", "12345678");
    expect(verificationDetail(check)).toBe(detail);
    expect(verificationDetail({ ...check, check: "legibility" })).toContain("Text unreadable");
    const page = await send("/p/" + portal.token, undefined, headers);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Detected across uploads");
    expect(html).not.toMatch(/workbench|deterministic|non-summing|Socrata|strictly unbundled|evidence graph|discrepancy sheet|co-pilot/i);
    await upload(start, { "X-PiStack-Sample": "1" });
    await upload(end, { "User-Agent": "Googlebot/2.1" });
    await upload(end, { "X-PiStack-Sample": "1" });
    await upload(start);
    expect(friction()).toHaveLength(1);
    expect(events(ops).filter(e => e.stage === "own_data_success")).toHaveLength(0);
    await upload(end);
    await upload(end);
    expect(events(ops).filter(e => e.stage === "own_data_success")).toMatchObject([
      { route: "/api/v1/portal/:token/upload", isBot: false },
    ]);
  });

  it("counts a verified multipart file once across filenames and slots, excluding bots and samples", async () => {
    const ops = mockOps();
    const created = await send("/api/v1/portals", JSON.stringify({
      workspaceId: "firm-multipart", templateId: "tpl_demo_vendor_kyb_gstin", clientEntityName: "River Consulting Ltd",
    }), headers);
    const { portal } = await created.json() as { portal: PortalSnapshot };
    const upload = async (filename: string, slotId: string, ua = headers["User-Agent"]) => {
      const body = new FormData();
      body.set("slotId", slotId);
      body.set("forceDeterministic", "true");
      body.set("file", new File(["Account Holder: River Consulting Ltd\nIBAN: DE89370400440532013000\nPAN: ABCPE1234F"], filename));
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(origin + "/api/v1/portal/" + portal.token + "/upload", {
        method: "POST", body, headers: { ...headers, "User-Agent": ua },
      }), bindings, ctx);
      await waitOnExecutionContext(ctx);
      expect(await res.json()).toHaveProperty("uploadedDocument.verificationStatus", "verified");
    };
    await upload("bank-sample.txt", "iban_bank_proof");
    await upload("bank.txt", "iban_bank_proof", "Googlebot");
    expect(events(ops).some(e => e.stage === "own_data_success")).toBe(false);
    await upload("bank.txt", "iban_bank_proof");
    await upload("copy.txt", "gstin_vat_certificate");
    expect(events(ops).filter(e => e.stage === "own_data_success")).toHaveLength(1);
    const html = await (await send("/p/" + portal.token)).text();
    const findings = html.slice(html.indexOf('id="slot-findings-iban_bank_proof"')).split("upload-audit-card")[0];
    expect(findings).toContain("($49/mo)");
    expect(findings).toContain('href="/checkout/pro"');
    expect(findings).toContain('href="/?wise=1"');
  });

  it("counts only verified original uploads as successes, even on a built-in checklist", async () => {
    const ops = mockOps();
    const clientEntityName = "River Consulting Ltd";
    const created = await send("/api/v1/portals", JSON.stringify({
      workspaceId: "firm-custom-builtin", templateId: "tpl_demo_vendor_kyb_gstin", clientEntityName,
    }), headers);
    const { portal } = await created.json() as { portal: PortalSnapshot };
    const path = "/api/v1/portal/" + portal.token;
    const view = await send("/p/" + portal.token, undefined,
      { ...headers, "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" });
    expect(await view.text()).not.toContain("beacon.js");
    expect(view.headers.get("referrer-policy")).toBe("no-referrer");
    expect(events(ops)).toMatchObject([{ stage: "pageview", route: "/p/:portalToken" }]);
    ops.mockClear();
    const upload = (contentText: string, extra = {}, query = "") => send(path + "/upload" + query, JSON.stringify({
      slotId: "iban_bank_proof", filename: "letter.txt", contentText, forceDeterministic: true,
    }), { ...headers, ...extra });
    const valid = "Account Holder: River Consulting Ltd\nIBAN: DE89370400440532013000";
    await upload(valid, { "X-PiStack-Sample": "1" });
    await upload(valid, { Referer: origin + "/?qa=1" });
    await upload(valid, {}, "?sample=1");
    expect(events(ops).map(e => e.stage)).toEqual(["sample_run", "sample_run", "sample_run"]);
    ops.mockClear();
    await upload(buildPortalSamplePayloads(clientEntityName).iban_bank_proof[0].content);
    await upload("Account Holder: River Consulting Ltd\nIBAN: DE00370400440532013000");
    await upload("Account Holder: River Consulting Ltd\nIBAN: DE89370400440532013000");
    await send(path + "/finalize", "{}", headers);
    const funnel = events(ops);
    expect(funnel.map(e => e.stage).sort()).toEqual(["own_data_success", "real_run", "real_run", "sample_run"]);
    expect(funnel.every(e => !e.isBot && e.route === "/api/v1/portal/:token/upload")).toBe(true);
    expect(JSON.stringify(funnel)).not.toMatch(/DE89|River|\.ci1|letter.txt/);
  });
});

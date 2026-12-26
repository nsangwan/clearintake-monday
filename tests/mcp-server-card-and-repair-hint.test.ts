import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { resetMcpQuotaForTests } from "../src/mcp";
import { DEFAULT_POLAR_PRO_CHECKOUT_URL } from "../src/polar";

const TRACKED_CHECKOUT_URL = "https://clearintake.pistacks.com/checkout/pro";

beforeEach(() => {
  resetMcpQuotaForTests();
});

async function callMcpTool(
  name: string,
  args: unknown,
  extraEnv?: Record<string, unknown>,
  captureTelemetry = false,
) {
  const ctx = createExecutionContext();
  const req = new Request("https://clearintake.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(captureTelemetry ? { "x-ops-telemetry-test": "1" } : {}) },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const mergedEnv = { ...env, ...extraEnv } as Env;
  const res = await worker.fetch(req, mergedEnv, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

describe("GET & HEAD /.well-known/mcp/server-card.json", () => {
  it("returns HTTP 200 JSON with Cache-Control, zero Set-Cookie, tools, and live Polar + Wise pricing", async () => {
    const res = await exports.default.fetch(
      "https://clearintake.pistacks.com/.well-known/mcp/server-card.json",
      { method: "GET" },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const card = (await res.json()) as {
      serverInfo: {
        name: string;
        title: string;
        version: string;
        description: string;
        websiteUrl: string;
      };
      mcpEndpoint: string;
      transport: { type: string; endpoint: string };
      capabilities: { tools: { listChanged: boolean } };
      discovery: { mcpManifest: string; serverCard: string; llmsTxt: string };
      pricing: {
        freeTier: string;
        proPlan: string;
        checkoutUrl: string;
        pricingUrl: string;
        wiseB2bInvoiceUrl: string;
        wiseB2bInvoiceEndpoint: string;
        supportedCurrencies: string[];
      };
      tools: Array<{ name: string }>;
    };

    expect(card.serverInfo).toMatchObject({
      name: "io.github.nsangwan/clearintake",
      version: "1.0.2",
      websiteUrl: "https://clearintake.pistacks.com",
    });
    expect(card.mcpEndpoint).toBe("https://clearintake.pistacks.com/mcp");
    expect(card.transport).toEqual({
      type: "streamable-http",
      endpoint: "https://clearintake.pistacks.com/mcp",
    });
    expect(card.capabilities).toEqual({ tools: { listChanged: false } });
    expect(card.discovery).toEqual({
      mcpManifest: "https://clearintake.pistacks.com/.well-known/mcp.json",
      serverCard: "https://clearintake.pistacks.com/.well-known/mcp/server-card.json",
      llmsTxt: "https://clearintake.pistacks.com/llms.txt",
    });
    expect(card.pricing.checkoutUrl).toBe(TRACKED_CHECKOUT_URL);
    expect(card).toMatchObject({ _meta: { upgrade: { pro: { checkoutUrl: TRACKED_CHECKOUT_URL } } } });
    expect(card.pricing.proPlan).toContain("$49/mo");
    expect(card.pricing.wiseB2bInvoiceUrl).toBe("https://clearintake.pistacks.com/?wise=1");
    expect(card.pricing.wiseB2bInvoiceEndpoint).toBe("https://clearintake.pistacks.com/api/v1/lead");
    expect(card.pricing.supportedCurrencies).toEqual(["USD", "EUR", "GBP", "CAD"]);
    expect(card.tools.map((t) => t.name)).toEqual([
      "verify_business_identifiers",
      "verify_statement_month_coverage",
    ]);
  });

  it("supports HEAD /.well-known/mcp/server-card.json with HTTP 200, matching headers, empty body, and zero Set-Cookie", async () => {
    const res = await exports.default.fetch(
      "https://clearintake.pistacks.com/.well-known/mcp/server-card.json",
      { method: "HEAD" },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(await res.text()).toBe("");
  });
});

describe("GET /llms.txt", () => {
  it("includes live Polar checkout URL, pricing, Wise B2B option, and server-card discovery link", async () => {
    const res = await exports.default.fetch("https://clearintake.pistacks.com/llms.txt");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("Set-Cookie")).toBeNull();

    const text = await res.text();
    expect(text).toContain("https://clearintake.pistacks.com/.well-known/mcp/server-card.json");
    expect(text).toContain(TRACKED_CHECKOUT_URL);
    expect(text).toContain("$49/mo");
    expect(text).toContain("Wise B2B");
    expect(text).toContain("https://clearintake.pistacks.com/?wise=1");
    expect(text).toContain("https://clearintake.pistacks.com/api/v1/lead");
  });
});

describe("POST /mcp repairHint & live Polar checkout surfacing", () => {
  it("auto-detects a formatted GSTIN and keeps a wrong check digit invalid in a batch", async () => {
    const prefix = " 27-aab\u200bcu 9603r\u200d1-z";
    const rpc = await callMcpTool("verify_business_identifiers", {
      identifiers: [prefix + "n ", { type: "GSTIN", value: prefix + "m " }],
    });
    expect(rpc).toMatchObject({ error: {
      message: expect.stringContaining("GST certificate and retry for free"),
    } });
    expect(rpc).toMatchObject({ error: { code: -32602, data: {
      passed: false,
      results: [
        { valid: true, detectedType: "GSTIN", normalized: "27AABCU9603R1ZN" },
        { valid: false, detectedType: "GSTIN", normalized: "27AABCU9603R1ZM" },
      ],
      repairHint: { expectedCheckDigit: "N", actualCheckDigit: "M" },
    } } });
  });

  it("distinguishes a document without matches from a zero-width formatted GSTIN", async () => {
    const scan = (documentText: string) => callMcpTool("verify_business_identifiers", {
      documentText, allowedTypes: ["GSTIN"],
    });
    expect(await scan("Invoice without a tax ID")).toMatchObject({
      result: { structuredContent: { passed: false, repairHint: { rule: "tax_id_checksum:NO_CANDIDATES" } } },
    });
    expect(await scan("GSTIN: 27-aab\u200bcu 9603r-1zn")).toMatchObject({
      result: { structuredContent: { passed: true, validCount: 1 } },
    });
  });

  it("returns actionable repairHint with minimalValidExample and live Polar checkoutUrl on month_coverage_gap", async () => {
    const gapRpc = (await callMcpTool("verify_statement_month_coverage", {
      requiredStartMonth: "2026-04",
      requiredEndMonth: "2026-09",
      statements: [
        { label: "Q1 Statement", startDate: "2026-04-01", endDate: "2026-06-30" },
        { label: "Sep Statement", startDate: "2026-09-01", endDate: "2026-09-30" },
      ],
    })) as {
      error: {
        data: {
          passed: boolean;
          missingMonths: string[];
          repairHint?: {
            rule: string;
            missingMonths: string[];
            recommendedAction: string;
            minimalValidExample: Record<string, unknown>;
          };
          proUpgrade: {
            trigger: string;
            checkoutUrl?: string;
            upgradeUrl: string;
          };
        };
      };
    };

    const sc = gapRpc.error.data;
    expect(sc.passed).toBe(false);
    expect(sc.missingMonths).toEqual(["2026-07", "2026-08"]);
    expect(sc.repairHint).toMatchObject({
      expectedFormat: expect.stringContaining("YYYY-MM"),
      proPlan: expect.stringContaining("$49/mo"),
      recommendedAction: expect.stringContaining("YYYY-MM"),
      checkoutUrl: TRACKED_CHECKOUT_URL,
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
    });
    expect(gapRpc.error).toMatchObject({
      message: expect.stringContaining("2026-07, 2026-08"),
    });
    expect(gapRpc.error).toMatchObject({ message: expect.stringContaining(TRACKED_CHECKOUT_URL) });
    expect(sc.repairHint?.rule).toBe("month_coverage_gap");
    expect(sc.repairHint?.missingMonths).toEqual(["2026-07", "2026-08"]);
    expect(sc.repairHint?.recommendedAction).toContain("2026-07");
    expect(sc.proUpgrade.trigger).toBe("month_coverage_gap");
    expect(sc.proUpgrade.checkoutUrl).toBe(TRACKED_CHECKOUT_URL);

    // Retrying with repairHint.minimalValidExample must deterministically pass with no repairHint
    const retryRpc = (await callMcpTool(
      "verify_statement_month_coverage",
      sc.repairHint!.minimalValidExample,
    )) as {
      result: {
        structuredContent: {
          passed: boolean;
          missingMonths: string[];
          repairHint?: unknown;
          proUpgrade: { checkoutUrl?: string };
        };
      };
    };
    expect(retryRpc.result.structuredContent.passed).toBe(true);
    expect(retryRpc.result.structuredContent.missingMonths).toEqual([]);
    expect(retryRpc.result.structuredContent.repairHint).toBeUndefined();
    expect(retryRpc.result.structuredContent.proUpgrade).toMatchObject({
      proPlan: expect.stringContaining("$49/mo"),
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
    });
    expect(retryRpc.result.structuredContent.proUpgrade.checkoutUrl).toBe(TRACKED_CHECKOUT_URL);
  });

  it("returns repairHint with minimalValidExample and live Polar checkoutUrl on checksum failure and -32602 invalid params", async () => {
    const badIdRpc = (await callMcpTool("verify_business_identifiers", {
      identifier: "27AABCU9603R1ZZ",
      type: "GSTIN",
    })) as {
      error: {
        data: {
          passed: boolean;
          repairHint?: {
            rule: string;
            recommendedAction: string;
            minimalValidExample: Record<string, unknown>;
          };
          proUpgrade: { checkoutUrl?: string };
        };
      };
    };
    expect(badIdRpc.error.data.passed).toBe(false);
    expect(badIdRpc.error.data.repairHint).toMatchObject({
      expectedFormat: expect.stringContaining("AAAAA9999A"),
      expectedCheckDigit: "N",
      actualCheckDigit: "Z",
      proPlan: expect.stringContaining("$49/mo"),
      recommendedAction: expect.stringMatching(/checksum mismatch.*'N'.*'Z'.*15 characters.*certificate/),
      checkoutUrl: TRACKED_CHECKOUT_URL,
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
    });
    expect(badIdRpc.error.data.repairHint?.rule).toBe("tax_id_checksum:GSTIN");
    expect(badIdRpc.error.data.proUpgrade.checkoutUrl).toBe(TRACKED_CHECKOUT_URL);

    // Retry with minimalValidExample passes
    const retryIdRpc = (await callMcpTool(
      "verify_business_identifiers",
      badIdRpc.error.data.repairHint!.minimalValidExample,
    )) as {
      result: { structuredContent: { passed: boolean; repairHint?: unknown } };
    };
    expect(retryIdRpc.result.structuredContent.passed).toBe(true);
    expect(retryIdRpc.result.structuredContent.repairHint).toBeUndefined();

    // Missing statements param returns -32602 with repairHint + checkoutUrl
    const missingStatementsRpc = (await callMcpTool("verify_statement_month_coverage", {})) as {
      error: {
        code: number;
        data: {
          isError: boolean;
          repairHint: {
            rule: string;
            recommendedAction: string;
            minimalValidExample: Record<string, unknown>;
          };
          proUpgrade: { checkoutUrl?: string };
        };
      };
    };
    expect(missingStatementsRpc.error.code).toBe(-32602);
    expect(missingStatementsRpc.error.data.isError).toBe(true);
    expect(missingStatementsRpc.error.data.repairHint.rule).toBe("MCP_MISSING_STATEMENTS");
    expect(missingStatementsRpc.error.data.proUpgrade.checkoutUrl).toBe(TRACKED_CHECKOUT_URL);
  });
});

it("omits malformed probes and failed GSTIN batches from telemetry", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 202 }));
  try {
    for (const [name, args] of [
      ["verify_business_identifiers", {}],
      ["verify_business_identifiers", { type: "GSTIN", identifier: "test" }],
      ["verify_business_identifiers", { type: "EIN", identifier: "123" }],
      ["verify_business_identifiers", { type: "IBAN", identifier: "DE00" }],
      ["verify_business_identifiers", { type: "VAT", identifier: "1" }],
      ["verify_business_identifiers", { type: "PAN", identifier: "abc" }],
      ["verify_business_identifiers", { gstin: "27AABCU9603R1Z" }],
      ["verify_business_identifiers", { type: "GSTIN", identifiers: ["27AABCU9603R1ZM", "dummy"] }],
      ["verify_statement_month_coverage", { statements: ["2026-02-30"], requiredMonthsCount: 2 }],
      ["verify_statement_month_coverage", { statements: ["2026-03 to 2026-01"], requiredMonthsCount: 3 }],
      ["verify_statement_month_coverage", { statements: ["Statement Period: 2026-03 to 2026-01"], requiredMonthsCount: 3 }],
      ["verify_statement_month_coverage", { statements: [{ text: "Mar 2026 to Jan 2026" }], requiredMonthsCount: 3 }],
      ["verify_business_identifiers", { identifiers: ["27AABCU9603R1ZN", {}] }],
      ["verify_business_identifiers", { identifier: "27AABCU9603R1ZN", type: "WRONG" }],
      ["verify_business_identifiers", { identifier: "27AABCU9603R1ZN", identifiers: 7 }],
      ["verify_statement_month_coverage", { statements: ["2026-01", 5], requiredMonthsCount: 1 }],
      ["verify_statement_month_coverage", { statements: ["2026-01", "2026-02"], requiredMonthsCount: "NaN" }],
      ["verify_statement_month_coverage", { statements: ["2026-01"], requiredMonths: ["2026-01", "2026-13"] }],
      ["verify_statement_month_coverage", { statements: ["2026-01", "2026-03"], requiredMonths: ["2026-01", "2026-03"] }],
      ["verify_statement_month_coverage", { statements: [{ startDate: "2026-02-30" }], requiredMonthsCount: 1 }],
      ["verify_business_identifiers", { identifiers: [" ", {}, "\u200b"] }],
      ["verify_statement_month_coverage", { requiredMonthsCount: 2, statements: [] }],
      ["verify_statement_month_coverage", { requiredMonthsCount: 2, statements: ["junk"] }],
    ] as const) {
      expect(await callMcpTool(name, args, undefined, true)).toMatchObject({
        error: { code: -32602, data: { _meta: { upgrade: { pro: { checkoutUrl: TRACKED_CHECKOUT_URL } } }, repairHint: {
          minimalValidExample: expect.any(Object),
          checkoutUrl: TRACKED_CHECKOUT_URL,
          wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
        } } },
      });
    }
    expect(spy).not.toHaveBeenCalled();
    await callMcpTool("verify_business_identifiers", {
      type: "GSTIN", identifiers: ["27AABCU9603R1ZZ", "27AABCU9603R1ZZ"],
    }, undefined, true);
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it("shows standalone limits, payment links and activation in every tools/list description", async () => {
  const response = await exports.default.fetch("https://clearintake.example/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const { result } = await response.json<{ result: { tools: { description: string }[] } }>();
  expect(result.tools).toHaveLength(2);
  for (const { description } of result.tools) {
    expect(description).toContain("Free Starter ($0/mo) includes 25 MCP checks/month, 3 templates, and 150,000 Workers AI tokens/month");
    expect(description).not.toContain("Unlimited MCP checks on both plans");
    expect(description.toLowerCase()).not.toContain("deterministic");
    expect(description).toContain("Standalone Firm Pro ($49/mo) includes higher MCP check volume, 1,500,000 Workers AI tokens/month");
    expect(description).toContain(`Polar checkout: ${TRACKED_CHECKOUT_URL} or https://clearintake.pistacks.com/checkout/firm-pro`);
    expect(description).toContain("Wise B2B invoice: https://clearintake.pistacks.com/?wise=1");
    expect(description).toContain("Pricing: https://clearintake.pistacks.com/pricing");
    expect(description).toContain("Activate your CINT- license in your standalone workspace after checkout.");
  }
});

it("offers the same free limits and upgrade paths on discovery and both tool results", async () => {
  const fetchRpc = async (method: string) => (await exports.default.fetch("https://clearintake.example/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
  })).json();
  for (const response of [
    await fetchRpc("ping"), await fetchRpc("initialize"), await fetchRpc("tools/list"),
    await callMcpTool("verify_business_identifiers", { identifier: "27AABCU9603R1ZN" }),
    await callMcpTool("verify_statement_month_coverage", { statements: ["2026-04"], requiredMonthsCount: 1 }),
  ]) {
    expect(JSON.stringify(response).toLowerCase()).not.toContain("deterministic");
    expect(response).toMatchObject({ result: { _meta: { upgrade: {
      pricingUrl: "https://clearintake.pistacks.com/pricing",
      free: { monthlyAiTokens: 150000, identifierChecks: 25 },
      pro: { price: "$49/mo", checkoutUrl: TRACKED_CHECKOUT_URL },
      wiseB2b: { invoiceUrl: "https://clearintake.pistacks.com/?wise=1" },
    } } } });
  }
});

it("enforces the 25/month free MCP quota per client key with actionable upgrade links", async () => {
  const headers = {
    "Content-Type": "application/json",
    "x-clearintake-workspace": "quota-test-ws",
  };
  for (let i = 0; i < 25; i++) {
    const res = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: i + 1,
        method: "tools/call",
        params: {
          name: "verify_business_identifiers",
          arguments: { identifier: "27AABCU9603R1ZN", type: "GSTIN" },
        },
      }),
    });
    expect(res.status).toBe(200);
  }
  const blocked = await exports.default.fetch("https://clearintake.example/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 26,
      method: "tools/call",
      params: {
        name: "verify_business_identifiers",
        arguments: { identifier: "27AABCU9603R1ZN", type: "GSTIN" },
      },
    }),
  });
  expect(blocked.status).toBe(429);
  const payload = await blocked.json<{
    error: {
      code: number;
      message: string;
      data: {
        upgradeUrl: string;
        pricingUrl: string;
        wiseB2bInvoiceEndpoint: string;
        _meta: { quota: { limit: number; used: number; remaining: number } };
      };
    };
  }>();
  expect(payload.error.code).toBe(-32029);
  expect(payload.error.message).toContain("25/25");
  expect(payload.error.message).toContain("/checkout/pro");
  expect(payload.error.message).toContain("/pricing");
  expect(payload.error.message).toContain("/api/v1/lead");
  expect(payload.error.data.upgradeUrl).toBe(TRACKED_CHECKOUT_URL);
  expect(payload.error.data.pricingUrl).toBe("https://clearintake.pistacks.com/pricing");
  expect(payload.error.data.wiseB2bInvoiceEndpoint).toBe("https://clearintake.pistacks.com/api/v1/lead");
  expect(payload.error.data._meta.quota).toMatchObject({ limit: 25, used: 25, remaining: 0 });
});

it("offers a repair for missing tool names", async () => {
  expect(await callMcpTool("", {})).toMatchObject({
    error: { code: -32602, data: { _meta: { upgrade: { pro: { checkoutUrl: TRACKED_CHECKOUT_URL } } }, repairHint: { recommendedAction: expect.any(String) } } },
  });
});

it.each(["pro", "firm-pro", "polar"])("redirects checkout/%s only to Polar", async tier => {
  const seen = new Set<string>();
  for (const prefix of ["", "", "/api", "/api"]) {
    const result = await exports.default.fetch("https://clearintake.example" + prefix + "/checkout/" + tier +
      "?next=https://invalid.example&reference_id=caller&recovery=private", { redirect: "manual" });
    expect(result.status).toBe(307);
    expect(result.headers.get("cache-control")).toBe("no-store");
    const target = new URL(result.headers.get("location")!);
    const reference = target.searchParams.get("reference_id")!;
    expect(reference).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(target.href).toBe(DEFAULT_POLAR_PRO_CHECKOUT_URL + "?reference_id=" + reference);
    seen.add(reference);
  }
  expect(seen.size).toBe(4);
});

it("normalizes wrapped fiscal-year months and labeled GSTINs without changing the checksum", async () => {
  expect(await callMcpTool("verify_statement_month_coverage", { payload: JSON.stringify({
    required_months: ["Feb 2026", "Dec 2025", 202601, "2026-01"],
    statements: [{ month: "202602" }, { start_month: "Dec 2025", end_month: 202601 }],
  }) })).toMatchObject({ result: { structuredContent: { passed: true,
    requiredWindow: { requiredMonths: ["2025-12", "2026-01", "2026-02"] } } } });
  expect(await callMcpTool("verify_business_identifiers", {
    input: { identifiers: ["GSTIN: 27-aabcu9603r-1zn", "GSTIN: 27-aabcu9603r-1zm"] },
  })).toMatchObject({ error: { code: -32602, data: { passed: false, validCount: 1,
    repairHint: { expectedCheckDigit: "N", actualCheckDigit: "M" } } } });
});

it.each([
  ["{", -32700],
  ["{}", -32600],
  [JSON.stringify({ jsonrpc: "2.0", id: 2, method: "unknown" }), -32601],
  [JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call" }), -32602],
])("includes a retry and both upgrade links on protocol error %s", async (body, code) => {
  const response = await exports.default.fetch("https://clearintake.example/mcp", { method: "POST", body });
  expect(await response.json()).toMatchObject({ error: { code, data: { repairHint: {
    recommendedAction: expect.any(String), minimalValidExample: expect.any(Object),
    checkoutUrl: TRACKED_CHECKOUT_URL, wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
  } } } });
});


it("keeps explicit statement dates authoritative over a month alias", async () => {
  expect(await callMcpTool("verify_statement_month_coverage", {
    statements: [{ month: "202601", startDate: "2026-03-01", endDate: "2026-03-31" }],
    requiredMonthsCount: 3,
  })).toMatchObject({ error: { code: -32602, data: {
    passed: false, coveredMonths: ["2026-03"], missingMonths: ["2026-01", "2026-02"],
  } } });
});

it("tracks real checkout GETs and tool runs only on production hosts", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
  try {
    const visit = async (path: string, headers = {}, method = "GET", host = "clearintake.pistacks.com") => {
      const ctx = createExecutionContext();
      const body = method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "verify_business_identifiers", arguments: { identifier: "27AABCU9603R1ZN" } } }) : undefined;
      const result = await worker.fetch(new Request(`https://${host}${path}`, { method, headers, body }), env, ctx);
      await waitOnExecutionContext(ctx);
      return result;
    };
    await visit("/checkout/pro?internal=1");
    await visit("/checkout/pro", {}, "HEAD");
    await visit("/checkout/pro", { "sec-purpose": "prefetch" });
    await visit("/checkout/pro", { "x-pistack-internal": "1" });
    await visit("/mcp", { "x-pistack-internal": "1" }, "POST");
    await visit("/mcp", { "x-pistack-synthetic": "1" }, "POST");
    await visit("/mcp", {}, "POST", "preview.workers.dev");
    await visit("/mcp", { "user-agent": "PiStackVerifier/1.0" }, "POST");
    expect(spy).not.toHaveBeenCalled();
    await visit("/mcp", { "user-agent": "MCPClient/1.0" }, "POST");
    await visit("/mcp", { "user-agent": "GPTBot" }, "POST", "clearintake.preps.in");
    for (const tier of ["pro", "firm-pro", "polar"]) {
      expect((await visit("/api/checkout/" + tier, navigation)).status).toBe(307);
    }
    const events = spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(events).toMatchObject([
      { stage: "mcp_call", isBot: false }, { stage: "mcp_call", isBot: true },
      ...Array(3).fill({ stage: "upgrade_click" }),
    ]);
  } finally {
    spy.mockRestore();
  }
});

it.each(["https://evil.example/checkout", "https://sandbox.polar.sh/test"])("offers Wise when Polar is unavailable (%s)", async url => {
  const result = await worker.fetch(new Request("https://clearintake.example/api/checkout/pro"),
    { ...env, POLAR_CHECKOUT_PRO_URL: url } as Env, createExecutionContext());
  expect(result.status).toBe(200);
  expect(result.headers.get("content-type")).toContain("text/html");
  const html = await result.text();
  expect(html).toContain('href="/?wise=1"');
  expect(html).not.toContain(url);
});

const navigation = {
  "user-agent": "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15",
  "sec-fetch-user": "?1", "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document", "sec-fetch-site": "same-origin", "cf-connecting-ip": "192.0.2.2",
};

it("counts only activated checkout navigations and shares a 30s cookie across aliases", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
  const visit = async (headers: HeadersInit, path = "/checkout/pro", method = "GET") => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://clearintake.pistacks.com" + path, { headers, method }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).hostname).toBe("buy.polar.sh");
    return res.headers.get("set-cookie");
  };
  try {
    expect(await visit(navigation, "/checkout/pro", "HEAD")).toBeNull();
    for (const override of [
      { "sec-fetch-user": "?0" }, { "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "iframe" },
      { "sec-fetch-site": "none" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" },
      { "user-agent": "Mozilla/5.0 Playwright" }, { "sec-fetch-site": "unknown" }, { "user-agent": "Mozilla/5.0 Googlebot" },
      { "user-agent": "curl/8.0" }, { "purpose": "prefetch" }, { "sec-purpose": "prerender" },
      { "x-moz": "preview" }, { "x-pistack-synthetic": "1" },
    ] as Record<string, string>[]) expect(await visit({ ...navigation, ...override })).toBeNull();
    const noActivation = new Headers(navigation);
    noActivation.delete("sec-fetch-user");
    expect(await visit(noActivation)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    const cookie = await visit({ ...navigation, referer: "https://user:pass@site.example/pricing?secret=1#fragment" });
    expect(cookie).toBe("__Host-clearintake_checkout=1; Max-Age=30; HttpOnly; Secure; SameSite=Lax; Path=/");
    for (const alias of ["/checkout/firm-pro", "/api/checkout/polar", "/api/checkout/pro/"]) {
      expect(await visit({ ...navigation, cookie: "other=1; " + cookie!.split(";")[0] }, alias)).toBeNull();
    }
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0]![1]?.body))).toMatchObject({
      stage: "upgrade_click", ipHash: expect.stringMatching(/^[0-9a-f]{16}$/), isBot: false, referrer: "https://site.example/pricing",
    });
    await visit({ ...navigation, referer: "https://clearintake.pistacks.com/p/private?x=y" });
    expect(JSON.parse(String(spy.mock.calls[1]![1]?.body)).referrer).toBe("https://clearintake.pistacks.com/p/:portalToken");
  } finally {
    spy.mockRestore();
  }
});

it("attributes discovery and keeps malformed calls and repairable failures offline with first-party upgrade links", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
  const meta = { upgrade: {
    pro: { checkoutUrl: TRACKED_CHECKOUT_URL },
    firmPro: { checkoutUrl: "https://clearintake.pistacks.com/checkout/firm-pro" },
    wiseB2b: { invoiceUrl: "https://clearintake.pistacks.com/?wise=1", intakeUrl: "https://clearintake.pistacks.com/api/v1/lead" },
  } };
  try {
    for (const method of ["initialize", "tools/list", "ping", "tools/call", "unknown", "card", "parse"]) {
      const ctx = createExecutionContext();
      const req = method === "card" ? new Request("https://clearintake.pistacks.com/.well-known/mcp/server-card.json")
        : new Request("https://clearintake.pistacks.com/mcp", { method: "POST",
          body: method === "parse" ? "{" : JSON.stringify({ jsonrpc: "2.0", id: 1, method }) });
      const res = await worker.fetch(req, env, ctx);
      await waitOnExecutionContext(ctx);
      const body = await res.json();
      expect(JSON.stringify(body)).not.toContain("buy.polar.sh");
      if (method === "card") expect(body).toMatchObject({ _meta: meta });
      else if (["tools/call", "unknown", "parse"].includes(method)) expect(body).toMatchObject({ error: { data: { _meta: meta } } });
      else expect(body).toMatchObject({ result: { _meta: meta } });
    }
    expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).toolName))
      .toEqual(["initialize", "tools/list", "ping"]);
    spy.mockClear();
    for (const [name, args, rule] of [
      ["verify_business_identifiers", { identifier: "dummy" }, "MCP_MISSING_IDENTIFIERS"],
      ["verify_business_identifiers", { identifiers: ["DE00370400440532013000", "27AABCU9603R1ZM"] }, "tax_id_checksum:GSTIN"],
      ["verify_statement_month_coverage", { requiredStartMonth: "Dec 2025", requiredMonthsCount: "3",
        statements: ["Feb 2026", 202512, "2025-12"] }, "month_coverage_gap"],
    ] as const) {
      const rpc = await callMcpTool(name, args, undefined, true);
      expect(rpc).not.toHaveProperty("result");
      expect(rpc).toMatchObject({ error: { code: -32602, data: { _meta: meta,
        repairHint: { rule, recommendedAction: expect.any(String), minimalValidExample: expect.any(Object) } } } });
    }
    expect(spy).not.toHaveBeenCalled();
    expect(await callMcpTool("verify_business_identifiers", { identifier: "27AABCU9603R1ZN" }, undefined, true))
      .toMatchObject({ result: { _meta: meta } });
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { DEFAULT_POLAR_PRO_CHECKOUT_URL } from "../src/polar";

const TRACKED_CHECKOUT_URL = "https://clearintake.pistacks.com/checkout/pro";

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
    expect(rpc).toMatchObject({ result: { structuredContent: {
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
      result: {
        structuredContent: {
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

    const sc = gapRpc.result.structuredContent;
    expect(sc.passed).toBe(false);
    expect(sc.missingMonths).toEqual(["2026-07", "2026-08"]);
    expect(sc.repairHint).toMatchObject({
      expectedFormat: expect.stringContaining("YYYY-MM"),
      proPlan: expect.stringContaining("$49/mo"),
      recommendedAction: expect.stringContaining("YYYY-MM"),
      checkoutUrl: TRACKED_CHECKOUT_URL,
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
    });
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
    expect(retryRpc.result.structuredContent.proUpgrade.checkoutUrl).toBe(TRACKED_CHECKOUT_URL);
  });

  it("returns repairHint with minimalValidExample and live Polar checkoutUrl on checksum failure and -32602 invalid params", async () => {
    const badIdRpc = (await callMcpTool("verify_business_identifiers", {
      identifier: "27AABCU9603R1ZZ",
      type: "GSTIN",
    })) as {
      result: {
        structuredContent: {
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
    expect(badIdRpc.result.structuredContent.passed).toBe(false);
    expect(badIdRpc.result.structuredContent.repairHint).toMatchObject({
      expectedFormat: expect.stringContaining("AAAAA9999A"),
      expectedCheckDigit: "N",
      actualCheckDigit: "Z",
      proPlan: expect.stringContaining("$49/mo"),
      recommendedAction: expect.stringMatching(/checksum mismatch.*'N'.*'Z'.*15 characters.*certificate/),
      checkoutUrl: TRACKED_CHECKOUT_URL,
      wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1",
    });
    expect(badIdRpc.result.structuredContent.repairHint?.rule).toBe("tax_id_checksum:GSTIN");
    expect(badIdRpc.result.structuredContent.proUpgrade.checkoutUrl).toBe(TRACKED_CHECKOUT_URL);

    // Retry with minimalValidExample passes
    const retryIdRpc = (await callMcpTool(
      "verify_business_identifiers",
      badIdRpc.result.structuredContent.repairHint!.minimalValidExample,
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

it("omits malformed probes and reports one anonymous friction event per failed GSTIN batch", async () => {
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
    const events = spy.mock.calls.filter(([url]) => String(url).includes("ops.pistacks.com"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(events.filter(e => e.kind === "friction")).toHaveLength(1);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("27AABCU9603R1ZZ");
  } finally {
    spy.mockRestore();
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
    expect(response).toMatchObject({ result: { _meta: { upgrade: {
      pricingUrl: "https://clearintake.pistacks.com/pricing",
      free: { monthlyAiTokens: 150000, deterministicChecks: "unlimited" },
      pro: { price: "$49/mo", checkoutUrl: TRACKED_CHECKOUT_URL },
      wiseB2b: { invoiceUrl: "https://clearintake.pistacks.com/?wise=1" },
    } } } });
  }
});

it("offers a repair for missing tool names", async () => {
  expect(await callMcpTool("", {})).toMatchObject({
    error: { code: -32602, data: { _meta: { upgrade: { pro: { checkoutUrl: TRACKED_CHECKOUT_URL } } }, repairHint: { recommendedAction: expect.any(String) } } },
  });
});

it.each(["pro", "firm-pro", "polar"])("redirects checkout/%s only to Polar", async tier => {
  const result = await exports.default.fetch("https://clearintake.example/checkout/" + tier + "?next=https://invalid.example", {
    redirect: "manual",
  });
  expect(result.status).toBe(307);
  expect(result.headers.get("location")).toBe(DEFAULT_POLAR_PRO_CHECKOUT_URL);
});

it("keeps synthetic negatives offline and emits one anonymized gap for an instrumented call", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 202 }));
  try {
    const gap = { requiredStartMonth: "Dec 2025", requiredMonthsCount: "3", statements: ["Feb 2026", 202512, "2025-12"] };
    await callMcpTool("verify_business_identifiers", { gstin: "27AABCU9603R1ZM" });
    await callMcpTool("verify_statement_month_coverage", gap);
    expect(spy).not.toHaveBeenCalled();
    expect(await callMcpTool("verify_statement_month_coverage", gap, undefined, true)).toMatchObject({
      result: { structuredContent: { passed: false, missingMonths: ["2026-01"],
        repairHint: { checkoutUrl: TRACKED_CHECKOUT_URL, wiseB2bInvoiceUrl: "https://clearintake.pistacks.com/?wise=1" } } },
    });
    const events = spy.mock.calls.filter(([url]) => String(url).includes("ops.pistacks.com"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(events.filter(e => e.kind === "friction")).toMatchObject([{ rule: "month_coverage_gap" }]);
    expect(JSON.stringify(events)).not.toContain("2026-01");
  } finally {
    spy.mockRestore();
  }
});

it("normalizes wrapped fiscal-year months and labeled GSTINs without changing the checksum", async () => {
  expect(await callMcpTool("verify_statement_month_coverage", { payload: JSON.stringify({
    required_months: ["Feb 2026", "Dec 2025", 202601, "2026-01"],
    statements: [{ month: "202602" }, { start_month: "Dec 2025", end_month: 202601 }],
  }) })).toMatchObject({ result: { structuredContent: { passed: true,
    requiredWindow: { requiredMonths: ["2025-12", "2026-01", "2026-02"] } } } });
  expect(await callMcpTool("verify_business_identifiers", {
    input: { identifiers: ["GSTIN: 27-aabcu9603r-1zn", "GSTIN: 27-aabcu9603r-1zm"] },
  })).toMatchObject({ result: { structuredContent: { passed: false, validCount: 1,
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
  })).toMatchObject({ result: { structuredContent: {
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
      expect((await visit("/api/checkout/" + tier)).status).toBe(307);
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

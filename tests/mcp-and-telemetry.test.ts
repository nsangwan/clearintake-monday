import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import registry from "../server.json";
import worker from "../src/index";
import { reportUnhandledWorkerError } from "../src/telemetry";
import { CLEARINTAKE_INDEXNOW_KEY } from "../src/ui/marketplace";
import { computeGstinCheckChar } from "../src/validators";

describe("ClearIntake Streamable HTTP MCP Server (/mcp & /.well-known/mcp.json)", () => {
  it("serves GET /.well-known/mcp.json, GET /mcp, and OPTIONS /mcp with CORS *", async () => {
    const optRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "OPTIONS",
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const wellKnownRes = await exports.default.fetch(
      "https://clearintake.example/.well-known/mcp.json",
    );
    expect(wellKnownRes.status).toBe(200);
    expect(wellKnownRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const manifest = (await wellKnownRes.json()) as {
      registryName: string;
      protocolVersion: string;
      icons: Array<{ src: string; mimeType: string; sizes: string[] }>;
      transport: { type: string; url: string };
      tools: Array<{ name: string }>;
    };
    expect(manifest.registryName).toBe("io.github.nsangwan/clearintake");
    expect(manifest).toMatchObject({
      version: "1.0.2",
      publisher: { url: "https://pistacks.com", supportEmail: "hello@pistacks.com" },
      icons: [
        {
          src: "https://clearintake.pistacks.com/icon.svg",
          mimeType: "image/svg+xml",
          sizes: ["any"],
        },
      ],
      transport: { url: "https://clearintake.pistacks.com/mcp" },
    });
    expect(manifest.protocolVersion).toBe("2025-03-26");
    expect(manifest.transport.type).toBe("streamable-http");
    expect(manifest.tools.map((t) => t.name)).toEqual([
      "verify_business_identifiers",
      "verify_statement_month_coverage",
    ]);

    const getMcpRes = await exports.default.fetch("https://clearintake.example/mcp");
    expect(getMcpRes.status).toBe(200);
    expect(getMcpRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const discovery = (await getMcpRes.json()) as {
      transport: string;
      tools: Array<{ name: string }>;
    };
    expect(discovery).toMatchObject({ endpoint: "https://clearintake.pistacks.com/mcp" });
    expect(discovery.transport).toBe("streamable-http");
    expect(discovery.tools).toHaveLength(2);
  });

  it("serves brand SVG icon at GET /icon.svg and matches server.json v1.0.2 registry schema", async () => {
    expect(registry.version).toBe("1.0.2");
    expect(registry.description.length).toBeLessThanOrEqual(100);
    expect(registry.icons).toEqual([
      {
        src: "https://clearintake.pistacks.com/icon.svg",
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ]);

    const iconRes = await exports.default.fetch("https://clearintake.example/icon.svg");
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get("Content-Type")).toBe("image/svg+xml; charset=utf-8");
    expect(iconRes.headers.get("Cache-Control")).toBe("public, max-age=86400");
    expect(iconRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const svgBody = await iconRes.text();
    expect(svgBody).toContain("<svg");
    expect(svgBody).toContain("</svg>");
  });

  it("handles JSON-RPC 2.0 initialize, notifications/initialized, ping, tools/list, and malformed payloads", async () => {
    const initRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
      }),
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const initJson = (await initRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { protocolVersion: string; serverInfo: { name: string; version: string } };
    };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("clearintake-monday");
    expect(initJson.result.serverInfo.version).toBe("1.0.2");

    const notifRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);

    const listRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listJson = (await listRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          title?: string;
          annotations?: {
            title?: string;
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
            idempotentHint?: boolean;
            openWorldHint?: boolean;
          };
          inputSchema: {
            properties: Record<string, Record<string, unknown>>;
          };
        }>;
      };
    };
    expect(listJson.result.tools).toHaveLength(2);
    expect(listJson.result.tools[0]!.name).toBe("verify_business_identifiers");
    expect(listJson.result.tools[1]!.name).toBe("verify_statement_month_coverage");

    const assertPropertyDescriptions = (props: Record<string, Record<string, unknown>>, prefix: string) => {
      for (const [key, schema] of Object.entries(props)) {
        const path = `${prefix}.${key}`;
        expect(typeof schema.description, path).toBe("string");
        expect(String(schema.description).trim().length, path).toBeGreaterThan(0);
        const items = schema.items as Record<string, unknown> | undefined;
        if (items && Array.isArray(items.oneOf)) {
          items.oneOf.forEach((variant, idx) => {
            const v = variant as Record<string, unknown>;
            if (v.properties && typeof v.properties === "object") {
              assertPropertyDescriptions(
                v.properties as Record<string, Record<string, unknown>>,
                `${path}[oneOf:${idx}]`,
              );
            }
          });
        }
      }
    };

    for (const tool of listJson.result.tools) {
      expect(typeof tool.title, `${tool.name}.title`).toBe("string");
      expect(tool.title!.trim().length, `${tool.name}.title`).toBeGreaterThan(0);
      expect(tool.annotations).toEqual({
        title: tool.title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      assertPropertyDescriptions(tool.inputSchema.properties, tool.name);
    }

    const badJsonRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    });
    expect(badJsonRes.status).toBe(400);
    const badJson = (await badJsonRes.json()) as { error: { code: number } };
    expect(badJson.error.code).toBe(-32700);
  });

  it("executes tools/call verify_business_identifiers across GSTIN, PAN, EIN, EU VAT, and IBAN", async () => {
    const gstinPrefix = "27AABCU9603R1Z";
    const validGstin = `${gstinPrefix}${computeGstinCheckChar(gstinPrefix)}`;

    const callRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "verify_business_identifiers",
          arguments: {
            identifiers: [
              validGstin,
              "AABCA4829K",
              "12-3456789",
              "DE123456789",
              "DE89370400440532013000",
            ],
          },
        },
      }),
    });
    expect(callRes.status).toBe(200);
    const rpc = (await callRes.json()) as {
      result: {
        isError: boolean;
        content: Array<{ type: string; text: string }>;
        structuredContent: {
          passed: boolean;
          totalChecked: number;
          validCount: number;
          invalidCount: number;
          results: Array<{
            detectedType: string;
            valid: boolean;
            parsedFields: Record<string, unknown>;
          }>;
          proUpgrade: {
            plan: string;
            trigger: string;
            reason: string;
            deliverables: string[];
            hostedPortalPathPattern: string;
            hostedMcpUrl: string;
            upgradeUrl: string;
          };
        };
      };
    };
    expect(rpc.result.isError).toBe(false);
    expect(rpc.result.structuredContent.passed).toBe(true);
    expect(rpc.result.structuredContent.validCount).toBe(5);
    expect(rpc.result.structuredContent.results[0]!.detectedType).toBe("GSTIN");
    expect(rpc.result.structuredContent.results[0]!.parsedFields.stateCode).toBe("27");
    expect(rpc.result.structuredContent.results[1]!.detectedType).toBe("PAN");
    expect(rpc.result.structuredContent.results[2]!.detectedType).toBe("EIN");
    expect(rpc.result.structuredContent.results[3]!.detectedType).toBe("VAT");
    expect(rpc.result.structuredContent.results[4]!.detectedType).toBe("IBAN");
    expect(rpc.result.structuredContent.proUpgrade.plan).toBe("ClearIntake Pro");
    expect(rpc.result.structuredContent.proUpgrade.trigger).toBe("verification_passed");
    expect(rpc.result.structuredContent.proUpgrade.hostedMcpUrl).toBe("https://clearintake.pistacks.com/mcp");
    expect(rpc.result.structuredContent.proUpgrade.deliverables).toHaveLength(3);
    expect(JSON.parse(rpc.result.content[0]!.text).proUpgrade.trigger).toBe("verification_passed");

    // Verify deterministic failure on corrupted GSTIN & IBAN check digits
    const failRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "verify_business_identifiers",
          arguments: {
            identifiers: ["27AABCS1234K1Z0", "DE00370400440532013000"],
          },
        },
      }),
    });
    const failRpc = (await failRes.json()) as {
      result: {
        structuredContent: {
          passed: boolean;
          invalidCount: number;
          results: Array<{ valid: boolean; reason: string }>;
          proUpgrade: {
            plan: string;
            trigger: string;
            reason: string;
            deliverables: string[];
          };
        };
      };
    };
    expect(failRpc.result.structuredContent.passed).toBe(false);
    expect(failRpc.result.structuredContent.invalidCount).toBe(2);
    expect(failRpc.result.structuredContent.results[0]!.reason).toContain("Mod-36");
    expect(failRpc.result.structuredContent.results[1]!.reason).toContain("Mod-97");
    expect(failRpc.result.structuredContent.proUpgrade.trigger).toBe("checksum_error");
    expect(failRpc.result.structuredContent.proUpgrade.reason).toContain("GSTIN/IBAN");
    expect(failRpc.result.structuredContent.proUpgrade.reason).toContain("Mod-36");
    expect(failRpc.result.structuredContent.proUpgrade.deliverables[0]).toContain("GSTIN Mod-36, PAN, and IBAN checksum gates");
  });

  it("executes tools/call verify_statement_month_coverage for contiguous pass and gap detection", async () => {
    const passRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: {
          name: "verify_statement_month_coverage",
          arguments: {
            requiredStartMonth: "2026-04",
            requiredMonthsCount: 6,
            statements: [
              { label: "Q1 Bank Statement", startDate: "2026-04-01", endDate: "2026-06-30" },
              { label: "Q2 Bank Statement", startDate: "2026-07-01", endDate: "2026-09-30" },
            ],
          },
        },
      }),
    });
    const passRpc = (await passRes.json()) as {
      result: {
        structuredContent: {
          passed: boolean;
          missingGapCount: number;
          coveredRequiredMonths: string[];
          proUpgrade: {
            plan: string;
            trigger: string;
            reason: string;
            deliverables: string[];
          };
        };
      };
    };
    expect(passRpc.result.structuredContent.passed).toBe(true);
    expect(passRpc.result.structuredContent.missingGapCount).toBe(0);
    expect(passRpc.result.structuredContent.coveredRequiredMonths).toHaveLength(6);
    expect(passRpc.result.structuredContent.proUpgrade.trigger).toBe("verification_passed");
    expect(passRpc.result.structuredContent.proUpgrade.deliverables).toHaveLength(3);

    const gapRes = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "verify_statement_month_coverage",
          arguments: {
            requiredStartMonth: "2026-04",
            requiredEndMonth: "2026-09",
            statements: [
              { startDate: "2026-04-01", endDate: "2026-06-30" },
              { startDate: "2026-08-01", endDate: "2026-09-30" },
            ],
          },
        },
      }),
    });
    const gapRpc = (await gapRes.json()) as {
      result: {
        structuredContent: {
          passed: boolean;
          missingMonths: string[];
          missingSummary: string;
          proUpgrade: {
            plan: string;
            trigger: string;
            reason: string;
            deliverables: string[];
            hostedPortalPathPattern: string;
            hostedMcpUrl: string;
            upgradeUrl: string;
          };
        };
      };
    };
    expect(gapRpc.result.structuredContent.passed).toBe(false);
    expect(gapRpc.result.structuredContent.missingMonths).toEqual(["2026-07"]);
    expect(gapRpc.result.structuredContent.missingSummary).toBe("Jul 2026 missing");
    expect(gapRpc.result.structuredContent.proUpgrade.plan).toBe("ClearIntake Pro");
    expect(gapRpc.result.structuredContent.proUpgrade.trigger).toBe("month_coverage_gap");
    expect(gapRpc.result.structuredContent.proUpgrade.reason).toContain("5/6 months covered");
    expect(gapRpc.result.structuredContent.proUpgrade.reason).toContain("Jul 2026 missing");
    expect(gapRpc.result.structuredContent.proUpgrade.deliverables[0]).toContain("/p/:token");
    expect(gapRpc.result.structuredContent.proUpgrade.hostedMcpUrl).toBe("https://clearintake.pistacks.com/mcp");
    expect(gapRpc.result.structuredContent.proUpgrade.upgradeUrl).toBe("https://clearintake.pistacks.com/pricing");
  });
});

describe("PiStack Ops Telemetry, Beacon CSP & IndexNow Routes", () => {
  it("injects ops.pistacks.com/beacon.js on HTML pages with CSP script-src/connect-src and serves IndexNow key", async () => {
    const htmlRes = await exports.default.fetch("https://clearintake.example/");
    expect(htmlRes.status).toBe(200);
    const csp = htmlRes.headers.get("Content-Security-Policy") || "";
    expect(csp).toContain("script-src");
    expect(csp).toContain("connect-src");
    expect(csp).toContain("https://ops.pistacks.com");

    const html = await htmlRes.text();
    expect(html).toContain(
      '<script defer src="https://ops.pistacks.com/beacon.js?v=1.0.1" data-app="clearintake-monday"></script>',
    );

    const keyRes = await exports.default.fetch(
      `https://clearintake.example/${CLEARINTAKE_INDEXNOW_KEY}.txt`,
    );
    expect(keyRes.status).toBe(200);
    expect(await keyRes.text()).toBe(CLEARINTAKE_INDEXNOW_KEY);
  });

  it("emits funnel, friction (verifier_fail), and error telemetry to https://ops.pistacks.com/v1/ingest and Sentry envelope endpoint", async () => {
    const capturedEvents: Array<Record<string, unknown>> = [];
    const capturedSentryItems: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://ops.pistacks.com/v1/ingest" && init?.body) {
        capturedEvents.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      }
      if (
        urlStr.startsWith(
          "https://o4511750465650688.ingest.de.sentry.io/api/4512593907089488/envelope/",
        ) &&
        init?.body
      ) {
        const lines = String(init.body).trim().split("\n");
        if (lines[2]) {
          capturedSentryItems.push(JSON.parse(lines[2]) as Record<string, unknown>);
        }
        return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
      }
      return new Response("not mocked", { status: 500 });
    });

    try {
      const ctx = createExecutionContext();
      const req = new Request("https://clearintake.pistacks.com/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ops-telemetry-test": "1",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: {
            name: "verify_business_identifiers",
            arguments: { identifier: "DE00370400440532013000", type: "IBAN" },
          },
        }),
      });

      const res = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, env, ctx);
      expect(res.status).toBe(200);

      reportUnhandledWorkerError(req, ctx, new TypeError("Simulated runtime TypeError"), "unit_test");
      await waitOnExecutionContext(ctx);

      expect(capturedEvents.some((e) => e.app === "clearintake-monday" && e.kind === "funnel" && e.stage === "mcp_call")).toBe(true);
      expect(
        capturedEvents.some(
          (e) =>
            e.app === "clearintake-monday" &&
            e.kind === "friction" &&
            e.category === "verifier_fail" &&
            e.rule === "tax_id_checksum:IBAN",
        ),
      ).toBe(true);
      expect(
        capturedEvents.some(
          (e) =>
            e.app === "clearintake-monday" &&
            e.kind === "error" &&
            e.errorName === "TypeError",
        ),
      ).toBe(true);

      expect(capturedSentryItems).toHaveLength(2);
      const frictionSentry = capturedSentryItems.find((i) => i.level === "warning") as {
        tags: Record<string, string>;
      };
      expect(frictionSentry.tags.app).toBe("clearintake-monday");
      expect(frictionSentry.tags.route).toBe("/mcp");
      expect(frictionSentry.tags.rule).toBe("tax_id_checksum:IBAN");

      const errorSentry = capturedSentryItems.find((i) => i.level === "error") as {
        tags: Record<string, string>;
      };
      expect(errorSentry.tags.app).toBe("clearintake-monday");
      expect(errorSentry.tags.route).toBe("/mcp");
      expect(errorSentry.tags.rule).toBe("unhandled:TypeError");
    } finally {
      spy.mockRestore();
    }
  });
});

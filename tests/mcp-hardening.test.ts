import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { MCP_TOOLS_CATALOG } from "../src/mcp";
import { canonicalizeMcpToolArguments } from "../src/mcpCanonicalize";
import { computeGstinCheckChar } from "../src/validators";

async function callMcpTool(
  name: string,
  args: unknown,
  customEnv?: Record<string, unknown>,
) {
  const req = new Request("https://clearintake.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });

  if (customEnv) {
    const ctx = createExecutionContext();
    const mergedEnv = { ...env, ...customEnv };
    const res = await worker.fetch(
      req as Request<unknown, IncomingRequestCfProperties>,
      mergedEnv as Env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return (await res.json()) as Record<string, unknown>;
  }

  const res = await exports.default.fetch(req);
  return (await res.json()) as Record<string, unknown>;
}

describe("MCP Input Canonicalization & Conversion Hardening", () => {
  const validGstin = `27AABCU9603R1Z${computeGstinCheckChar("27AABCU9603R1Z")}`;

  it("ensures every example in tools/list passes its own validator on the first try", async () => {
    expect(validGstin).toBe("27AABCU9603R1ZN");

    const idTool = MCP_TOOLS_CATALOG.find((t) => t.name === "verify_business_identifiers")!;
    for (const example of idTool.inputSchema.examples) {
      const rpc = (await callMcpTool("verify_business_identifiers", example)) as {
        result: { structuredContent: { passed: boolean; invalidCount: number } };
      };
      expect(rpc.result.structuredContent.passed, JSON.stringify(example)).toBe(true);
      expect(rpc.result.structuredContent.invalidCount).toBe(0);
    }

    const covTool = MCP_TOOLS_CATALOG.find((t) => t.name === "verify_statement_month_coverage")!;
    for (const example of covTool.inputSchema.examples) {
      const rpc = (await callMcpTool("verify_statement_month_coverage", example)) as {
        result: { structuredContent: { passed: boolean; missingGapCount: number } };
      };
      expect(rpc.result.structuredContent.passed, JSON.stringify(example)).toBe(true);
      expect(rpc.result.structuredContent.missingGapCount).toBe(0);
    }
  });

  it("unwraps payload/data/input/intake/request wrapper envelopes (including nested envelopes)", async () => {
    for (const wrapper of ["payload", "data", "input", "intake", "request"] as const) {
      const rpc = (await callMcpTool("verify_business_identifiers", {
        [wrapper]: { identifier: validGstin, type: "GSTIN" },
      })) as {
        result: { structuredContent: { passed: boolean; validCount: number } };
      };
      expect(rpc.result.structuredContent.passed, `wrapper=${wrapper}`).toBe(true);
      expect(rpc.result.structuredContent.validCount).toBe(1);
    }

    // Nested 3-level wrapper envelope
    const nested = (await callMcpTool("verify_statement_month_coverage", {
      request: {
        payload: {
          intake: {
            required_start_month: "2026-04",
            required_months_count: 3,
            statements: [{ start_date: "2026-04-01", end_date: "2026-06-30" }],
          },
        },
      },
    })) as {
      result: { structuredContent: { passed: boolean; missingGapCount: number } };
    };
    expect(nested.result.structuredContent.passed).toBe(true);
    expect(nested.result.structuredContent.missingGapCount).toBe(0);

    // Bounded depth: >4 nested wrappers stop unwrapping cleanly without throwing
    const overNested = canonicalizeMcpToolArguments("verify_business_identifiers", {
      request: { payload: { data: { input: { intake: { identifier: validGstin } } } } },
    });
    expect(overNested.identifier).toBeUndefined();
  });

  it("parses stringified JSON objects, arrays, and item entries safely", async () => {
    // Top-level stringified arguments
    const topStr = (await callMcpTool(
      "verify_business_identifiers",
      JSON.stringify({ identifier: validGstin, type: "GSTIN" }),
    )) as {
      result: { structuredContent: { passed: boolean; validCount: number } };
    };
    expect(topStr.result.structuredContent.passed).toBe(true);
    expect(topStr.result.structuredContent.validCount).toBe(1);

    // Stringified envelope + stringified array + stringified item object
    const batchStr = (await callMcpTool("verify_business_identifiers", {
      payload: JSON.stringify({
        identifiers: JSON.stringify([
          validGstin,
          JSON.stringify({ value: "DE89 3704 0044 0532 0130 00", identifier_type: "IBAN" }),
        ]),
      }),
    })) as {
      result: { structuredContent: { passed: boolean; validCount: number } };
    };
    expect(batchStr.result.structuredContent.passed).toBe(true);
    expect(batchStr.result.structuredContent.validCount).toBe(2);

    // Stringified statements array & numeric string required_months_count
    const covStr = (await callMcpTool("verify_statement_month_coverage", {
      required_start_month: "2026-04",
      required_months_count: "6",
      statements: JSON.stringify([
        { label: "Q1", start_date: "2026-04-01", end_date: "2026-06-30" },
        JSON.stringify({ name: "Q2", start_month: "2026-07", end_month: "2026-09" }),
      ]),
    })) as {
      result: { structuredContent: { passed: boolean; missingGapCount: number } };
    };
    expect(covStr.result.structuredContent.passed).toBe(true);
    expect(covStr.result.structuredContent.missingGapCount).toBe(0);
  });

  it("maps snake_case aliases and shorthand fields while letting canonical keys win", async () => {
    const docRes = (await callMcpTool("verify_business_identifiers", {
      document_text: `Vendor Tax Certificate\nGSTIN: 27-aabcu9603r-1zn\nPAN: aabcu9603r`,
      allowed_types: ["gstin", "pan"],
    })) as {
      result: { structuredContent: { passed: boolean; validCount: number } };
    };
    expect(docRes.result.structuredContent.passed).toBe(true);
    expect(docRes.result.structuredContent.validCount).toBe(2);

    // Shorthand { gstin: ... }
    const shorthand = (await callMcpTool("verify_business_identifiers", {
      gstin: "  27 aabcu 9603r 1zn  ",
    })) as {
      result: {
        structuredContent: {
          passed: boolean;
          results: Array<{ detectedType: string; normalized: string }>;
        };
      };
    };
    expect(shorthand.result.structuredContent.passed).toBe(true);
    expect(shorthand.result.structuredContent.results[0]!.detectedType).toBe("GSTIN");
    expect(shorthand.result.structuredContent.results[0]!.normalized).toBe(validGstin);

    // Canonical key takes precedence over snake_case alias
    const canonicalWins = canonicalizeMcpToolArguments("verify_business_identifiers", {
      documentText: "canonical",
      document_text: "snake",
    });
    expect(canonicalWins.documentText).toBe("canonical");
  });

  it("normalizes whitespace, hyphens, Unicode dashes, and lowercase on tax IDs before validation", async () => {
    const res = (await callMcpTool("verify_business_identifiers", {
      identifiers: [
        "  27-aabcu9603r–1zn  ",
        " aabcu 9603 r ",
        "12—3456789",
        "de 123.456.789",
        "de89 3704-0044–0532 0130 00",
      ],
    })) as {
      result: {
        structuredContent: {
          passed: boolean;
          validCount: number;
          results: Array<{ valid: boolean; detectedType: string; normalized: string }>;
        };
      };
    };
    expect(res.result.structuredContent.passed).toBe(true);
    expect(res.result.structuredContent.validCount).toBe(5);
    expect(res.result.structuredContent.results.map((r) => r.normalized)).toEqual([
      "27AABCU9603R1ZN",
      "AABCU9603R",
      "12-3456789",
      "DE123456789",
      "DE89370400440532013000",
    ]);
  });

  it("strictly rejects invalid GSTIN Mod-36 checksums and missing months with actionable errors", async () => {
    // 27AABCU9603R1ZM has bad check digit M (expected N)
    const badGstin = (await callMcpTool("verify_business_identifiers", {
      identifier: "  27-aabcu9603r-1zm  ",
      type: "GSTIN",
    })) as {
      result: {
        structuredContent: {
          passed: boolean;
          invalidCount: number;
          results: Array<{
            valid: boolean;
            normalized: string;
            reason: string;
            parsedFields: { expectedCheckDigit: string; actualCheckDigit: string };
          }>;
        };
      };
    };
    expect(badGstin.result.structuredContent.passed).toBe(false);
    expect(badGstin.result.structuredContent.invalidCount).toBe(1);
    const r = badGstin.result.structuredContent.results[0]!;
    expect(r.valid).toBe(false);
    expect(r.normalized).toBe("27AABCU9603R1ZM");
    expect(r.reason).toContain("Mod-36 checksum mismatch");
    expect(r.reason).toContain("'N'");
    expect(r.reason).toContain("27AABCU9603R1ZN");
    expect(r.parsedFields.expectedCheckDigit).toBe("N");
    expect(r.parsedFields.actualCheckDigit).toBe("M");

    // Genuine missing month gap still fails strictly even after snake_case canonicalization
    const gap = (await callMcpTool("verify_statement_month_coverage", {
      required_start_month: "2026-04",
      required_end_month: "2026-06",
      statements: [{ start_date: "2026-04-01", end_date: "2026-04-30" }],
    })) as {
      result: {
        structuredContent: {
          passed: boolean;
          missingMonths: string[];
          missingSummary: string;
        };
      };
    };
    expect(gap.result.structuredContent.passed).toBe(false);
    expect(gap.result.structuredContent.missingMonths).toEqual(["2026-05", "2026-06"]);
    expect(gap.result.structuredContent.missingSummary).toBe("May–Jun 2026 missing");
  });

  it("blocks prototype pollution (__proto__, constructor, prototype) in raw and stringified payloads", async () => {
    const rawJson =
      '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"verify_business_identifiers","arguments":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"polluted":true},"payload":"{\\"__proto__\\":{\\"polluted2\\":true},\\"identifier\\":\\"27AABCU9603R1ZN\\"}"}}}';

    const res = await exports.default.fetch("https://clearintake.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: rawJson,
    });
    expect(res.status).toBe(200);
    const rpc = (await res.json()) as {
      result: { structuredContent: { passed: boolean; validCount: number } };
    };
    expect(rpc.result.structuredContent.passed).toBe(true);
    expect(rpc.result.structuredContent.validCount).toBe(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined();

    const sanitized = canonicalizeMcpToolArguments(
      "verify_business_identifiers",
      JSON.parse('{"__proto__":{"x":1},"constructor":{"y":2},"prototype":{"z":3},"identifier":"AABCU9603R"}'),
    );
    expect(Object.prototype.hasOwnProperty.call(sanitized, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized, "prototype")).toBe(false);
    expect(sanitized.identifier).toBe("AABCU9603R");
  });

  it("surfaces validated Polar checkoutUrl in proUpgrade without leaking secrets or untrusted URLs", async () => {
    const withValidPolar = (await callMcpTool(
      "verify_business_identifiers",
      { identifier: validGstin },
      {
        POLAR_CHECKOUT_PRO_URL: "https://buy.polar.sh/polar_cl_test123",
        POLAR_WEBHOOK_SECRET: "whsec_super_secret_should_never_leak",
      },
    )) as {
      result: {
        structuredContent: {
          proUpgrade: { upgradeUrl: string; checkoutUrl?: string };
        };
      };
    };
    expect(withValidPolar.result.structuredContent.proUpgrade.upgradeUrl).toBe(
      "https://clearintake.pistacks.com/pricing",
    );
    expect(withValidPolar.result.structuredContent.proUpgrade.checkoutUrl).toBe(
      "https://clearintake.pistacks.com/checkout/pro",
    );
    expect(JSON.stringify(withValidPolar)).not.toContain("whsec_super_secret");

    // Invalid overrides stay behind the first-party Wise fallback.
    const withBadPolar = (await callMcpTool(
      "verify_business_identifiers",
      { identifier: validGstin },
      {
        POLAR_CHECKOUT_PRO_URL: "https://evil.example/polar_cl_spoof",
      },
    )) as {
      result: {
        structuredContent: {
          proUpgrade: { upgradeUrl: string; checkoutUrl?: string };
        };
      };
    };
    expect(withBadPolar.result.structuredContent.proUpgrade.checkoutUrl).toBe("https://clearintake.pistacks.com/checkout/pro");
    expect(withBadPolar.result.structuredContent.proUpgrade.upgradeUrl).toBe(
      "https://clearintake.pistacks.com/pricing",
    );
  });
});

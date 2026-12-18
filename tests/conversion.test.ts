import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BILLING_CURRENCIES,
  type ConversionBindings,
  validatePolarCheckoutUrl,
} from "../src/conversion";
import { bindUpgradeCtaTracking, type UpgradeCtaEventLike } from "../src/proDeliverables";
import worker from "../src/index";
import { OPS_INGEST_URL } from "../src/telemetry";

function createTestExecutionContext(): { ctx: ExecutionContext; pending: Promise<unknown>[] } {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return { ctx, pending };
}

function makeBindings(overrides: Partial<ConversionBindings> = {}): ConversionBindings {
  return Object.assign(Object.create(env), {
    INTAKE_LIMIT: { limit: vi.fn().mockResolvedValue({ success: true }) },
    INTENT_LIMIT: { limit: vi.fn().mockResolvedValue({ success: true }) },
    INTAKE_EMAIL: { send: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  });
}

async function callWorker(
  path: string,
  init: RequestInit = {},
  bindings: ConversionBindings = makeBindings(),
): Promise<Response> {
  const { ctx, pending } = createTestExecutionContext();
  const res = await worker.fetch(new Request("https://clearintake.example" + path, init), bindings, ctx);
  await Promise.allSettled(pending);
  return res;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/v1/config", () => {
  it("returns null Polar checkout URLs when not provisioned and exposes supported Wise currencies", async () => {
    const res = await callWorker("/api/v1/config", { method: "GET" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      checkout: { pro: null, business: null },
      currencies: [...BILLING_CURRENCIES],
    });
  });

  it("accepts valid https://buy.polar.sh/... and https://sandbox.polar.sh/... overrides", async () => {
    const proUrl = "https://buy.polar.sh/polar_cl_clearintake_pro_123";
    const bizUrl = "https://sandbox.polar.sh/polar_cl_clearintake_biz_456";
    const bindings = makeBindings({
      POLAR_CHECKOUT_PRO_URL: proUrl,
      POLAR_CHECKOUT_BUSINESS_URL: bizUrl,
    });
    const res = await callWorker("/api/v1/config", { method: "GET" }, bindings);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      checkout: { pro: proUrl, business: bizUrl },
      currencies: ["USD", "EUR", "GBP", "CAD"],
    });
  });

  it.each([
    "http://buy.polar.sh/polar_cl_insecure",
    "http://sandbox.polar.sh/polar_cl_insecure",
    "https://polar.sh/checkout/not-allowed-host",
    "https://evil.example/buy.polar.sh",
    "https://buy.polar.sh/",
    "https://sandbox.polar.sh/",
    "https://user:pass@buy.polar.sh/polar_cl_123",
    "https://buy.polar.sh:8443/polar_cl_123",
    "javascript:alert(1)",
    "",
  ])("rejects invalid checkout URL %j and fails closed to null", async (badUrl) => {
    expect(validatePolarCheckoutUrl(badUrl)).toBeNull();
    const bindings = makeBindings({ POLAR_CHECKOUT_PRO_URL: badUrl });
    const res = await callWorker("/api/v1/config", { method: "GET" }, bindings);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { checkout: { pro: string | null } };
    expect(body.checkout.pro).toBeNull();
  });

  it("falls back to POLAR_CHECKOUT_URL when POLAR_CHECKOUT_PRO_URL is empty/whitespace", async () => {
    const fallbackUrl = "https://buy.polar.sh/polar_cl_fallback_999";
    const bindings = makeBindings({
      POLAR_CHECKOUT_PRO_URL: "   ",
      POLAR_CHECKOUT_URL: fallbackUrl,
    });
    const res = await callWorker("/api/v1/config", { method: "GET" }, bindings);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { checkout: { pro: string | null } };
    expect(body.checkout.pro).toBe(fallbackUrl);
  });
});

describe("POST /api/v1/intent", () => {
  it("records upgrade_click telemetry once to pistack-ops and validates input", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      }
      return new Response(null, { status: 204 });
    });

    const res = await callWorker("/api/v1/intent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "203.0.113.10",
        "x-ops-telemetry-test": "1",
      },
      body: JSON.stringify({
        action: "upgrade_click",
        tier: "pro",
        source: "studio-upgrade-bar",
        currency: "EUR",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, recorded: true });
    expect(opsEvents).toHaveLength(1);
    expect(opsEvents[0]).toMatchObject({
      app: "clearintake-monday",
      kind: "funnel",
      route: "/api/v1/intent",
      stage: "upgrade_click",
      context: "studio-upgrade-bar:pro:EUR",
      isBot: false,
    });
  });

  it("enforces method, content-type, schema validation, and rate limits", async () => {
    const getRes = await callWorker("/api/v1/intent", { method: "GET" });
    expect(getRes.status).toBe(405);

    const ctRes = await callWorker("/api/v1/intent", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });
    expect(ctRes.status).toBe(415);

    const badAction = await callWorker("/api/v1/intent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "other" }),
    });
    expect(badAction.status).toBe(422);

    const limitedBindings = makeBindings({
      INTENT_LIMIT: { limit: vi.fn().mockResolvedValue({ success: false }) },
    });
    const limitedRes = await callWorker(
      "/api/v1/intent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "upgrade_click" }),
      },
      limitedBindings,
    );
    expect(limitedRes.status).toBe(429);
  });
});

describe("POST /api/v1/lead", () => {
  it("delivers Wise B2B invoice request via send_email and emits lead_intent telemetry on success", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      }
      return new Response(null, { status: 204 });
    });

    const sendSpy = vi.fn().mockResolvedValue(undefined);
    const bindings = makeBindings({ INTAKE_EMAIL: { send: sendSpy } });

    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.22",
          "x-ops-telemetry-test": "1",
        },
        body: JSON.stringify({
          email: "finance@acmeadvisory.com",
          company: "Acme Advisory LLP",
          plan: "pro",
          currency: "GBP",
          notes: "Annual invoice for 8 seats, PO-2026-42",
          source: "studio-wise-modal",
        }),
      },
      bindings,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      delivered: boolean;
      referenceId: string;
      mailtoHref: string;
      nextSteps: string;
    };
    expect(body.ok).toBe(true);
    expect(body.delivered).toBe(true);
    expect(body.referenceId).toMatch(/^ref_[a-f0-9]{24}$/);
    expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");
    expect(body.nextSteps).toContain("GBP");

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "intake@pistacks.com",
        to: "nitin.sngwn@gmail.com",
        replyTo: "finance@acmeadvisory.com",
        subject: expect.stringContaining("ClearIntake"),
        text: expect.stringContaining("Invoice currency (Wise B2B): GBP"),
      }),
    );

    expect(opsEvents).toHaveLength(1);
    expect(opsEvents[0]).toMatchObject({
      app: "clearintake-monday",
      kind: "funnel",
      route: "/api/v1/lead",
      stage: "lead_intent",
      context: "pro:GBP:studio-wise-modal",
      isBot: false,
    });
  });

  it("rejects invalid email and unsupported currency with 422 without sending email or telemetry", async () => {
    const sendSpy = vi.fn().mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const bindings = makeBindings({ INTAKE_EMAIL: { send: sendSpy } });

    const badEmailRes = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ops-telemetry-test": "1" },
        body: JSON.stringify({
          email: "not-an-email",
          company: "Acme LLP",
          currency: "USD",
        }),
      },
      bindings,
    );
    expect(badEmailRes.status).toBe(422);

    const badCurrencyRes = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ops-telemetry-test": "1" },
        body: JSON.stringify({
          email: "ops@acme.com",
          company: "Acme LLP",
          currency: "JPY",
        }),
      },
      bindings,
    );
    expect(badCurrencyRes.status).toBe(422);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("silently accepts hidden website honeypot with 200 without sending email or logging lead_intent", async () => {
    const sendSpy = vi.fn().mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const bindings = makeBindings({ INTAKE_EMAIL: { send: sendSpy } });

    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ops-telemetry-test": "1" },
        body: JSON.stringify({
          email: "bot@spam.example",
          company: "Spam Bot Inc",
          currency: "USD",
          website: "https://spam.example",
        }),
      },
      bindings,
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, delivered: false });
    expect(sendSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns 429 when per-IP rate limit is exceeded", async () => {
    const sendSpy = vi.fn().mockResolvedValue(undefined);
    const limitSpy = vi.fn().mockResolvedValue({ success: false });
    const bindings = makeBindings({
      INTAKE_LIMIT: { limit: limitSpy },
      INTAKE_EMAIL: { send: sendSpy },
    });

    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.99",
        },
        body: JSON.stringify({
          email: "ops@acme.com",
          company: "Acme LLP",
          currency: "CAD",
        }),
      },
      bindings,
    );

    expect(res.status).toBe(429);
    expect(limitSpy).toHaveBeenCalledWith({ key: "lead:198.51.100.99" });
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("returns 503 on email delivery failure and strictly suppresses lead_intent telemetry", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      }
      return new Response(null, { status: 204 });
    });

    const sendSpy = vi.fn().mockRejectedValue(new Error("SMTP rejected"));
    const bindings = makeBindings({ INTAKE_EMAIL: { send: sendSpy } });

    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ops-telemetry-test": "1",
        },
        body: JSON.stringify({
          email: "cfo@acme.com",
          company: "Acme LLP",
          plan: "pro",
          currency: "EUR",
        }),
      },
      bindings,
    );

    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      ok: boolean;
      delivered: boolean;
      mailtoHref: string;
      error: string;
    };
    expect(body.ok).toBe(false);
    expect(body.delivered).toBe(false);
    expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");
    expect(body.error).toContain("nitin@pistacks.com");

    // Must NOT emit lead_intent when delivery fails; only error event is emitted
    expect(opsEvents.some((e) => e.stage === "lead_intent")).toBe(false);
    expect(opsEvents.some((e) => e.kind === "error" && e.rule === "lead_email_delivery_failed")).toBe(true);
  });

  it("returns 503 when INTAKE_EMAIL binding is missing and suppresses lead_intent", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      }
      return new Response(null, { status: 204 });
    });

    const bindings = makeBindings({ INTAKE_EMAIL: undefined });
    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ops-telemetry-test": "1",
        },
        body: JSON.stringify({
          email: "cfo@acme.com",
          company: "Acme LLP",
          currency: "USD",
        }),
      },
      bindings,
    );

    expect(res.status).toBe(503);
    expect(opsEvents.some((e) => e.stage === "lead_intent")).toBe(false);
  });
});

describe("Standalone Conversion UI & monday.com Route Isolation", () => {
  it("renders dismissible ?checkout=success banner, Polar CTA (when configured), and Wise B2B dialog on standalone /", async () => {
    const proUrl = "https://buy.polar.sh/polar_cl_clearintake_live";
    const bindings = makeBindings({ POLAR_CHECKOUT_PRO_URL: proUrl });

    const res = await callWorker("/?checkout=success", { method: "GET" }, bindings);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('id="checkout-success-banner"');
    expect(html).toContain('id="dismiss-checkout-banner"');
    expect(html).toContain("CINT-");
    expect(html).toContain(`href="${proUrl}"`);
    expect(html).toContain('id="wise-invoice-dialog"');
    expect(html).toContain('name="website"');
    expect(html).toContain("Request Wise B2B Invoice");

    // /pricing also reflects the validated Polar checkout URL and stops propagation to beacon.js
    const pricingRes = await callWorker("/pricing", { method: "GET" }, bindings);
    expect(pricingRes.status).toBe(200);
    const pricingHtml = await pricingRes.text();
    expect(pricingHtml).toContain(`href="${proUrl}"`);
    expect(pricingHtml).toContain('data-intent-source="pricing-page"');
    expect(pricingHtml).toContain("/api/v1/intent");
    expect(pricingHtml).toContain("event.stopPropagation()");
  });

  it("does not suppress Wise modal click propagation in bindUpgradeCtaTracking while stopping Polar link bubbling", () => {
    const makeEl = (dataset: Record<string, string>, attrs: Record<string, string> = {}) => {
      const el = {
        dataset,
        closest(selector: string) {
          return selector === "[data-upgrade-cta]" && "upgradeCta" in dataset ? el : null;
        },
        getAttribute(name: string) {
          return attrs[name] ?? null;
        },
      };
      return el;
    };

    const listeners = new Map<string, Array<(e: UpgradeCtaEventLike) => void>>();
    const mockBody = {
      addEventListener(type: "click" | "auxclick", fn: (e: UpgradeCtaEventLike) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    try {
      bindUpgradeCtaTracking(mockBody);
      const clickHandlers = listeners.get("click") ?? [];
      expect(clickHandlers.length).toBe(1);

      // 1. Clicking Wise modal button must NOT stop propagation so openWiseModal() on document still fires
      const wiseBtn = makeEl(
        { upgradeCta: "wise-invoice-cta", intentTier: "pro", openWiseModal: "true" },
        { "data-open-wise-modal": "true" },
      );
      let wiseStopped = false;
      clickHandlers[0]!({
        target: wiseBtn,
        stopPropagation: () => {
          wiseStopped = true;
        },
      });
      expect(wiseStopped).toBe(false);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // 2. Clicking a buy.polar.sh checkout link MUST stopPropagation so beacon.js on document doesn't double-count
      const polarLink = makeEl(
        { upgradeCta: "studio-upgrade-bar", intentTier: "pro" },
        { href: "https://buy.polar.sh/polar_cl_live_123" },
      );
      let polarStopped = false;
      clickHandlers[0]!({
        target: polarLink,
        stopPropagation: () => {
          polarStopped = true;
        },
      });
      expect(polarStopped).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("keeps /board-view, /monday-view, and /monday-pricing 100% isolated from Polar/Wise/checkout=success even when Polar env is set", async () => {
    const proUrl = "https://buy.polar.sh/polar_cl_clearintake_live";
    const bindings = makeBindings({ POLAR_CHECKOUT_PRO_URL: proUrl });

    for (const path of ["/board-view?checkout=success", "/monday-view?checkout=success", "/monday-pricing"]) {
      const res = await callWorker(path, { method: "GET" }, bindings);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).not.toContain("checkout-success-banner");
      expect(html).not.toContain("standalone-upgrade-bar");
      expect(html).not.toContain("wise-invoice-dialog");
      expect(html).not.toContain("buy.polar.sh");
      expect(html).not.toContain("sandbox.polar.sh");
      expect(html).not.toContain("Wise B2B");
      expect(html).not.toContain("Activate Polar License Key");
    }
  });
});

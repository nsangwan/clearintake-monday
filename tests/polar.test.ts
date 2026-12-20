import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { POLAR_PRODUCT_ID } from "../src/polar";

const secret = "whsec_" + btoa("\xff\x00binary");
async function deliver(data: object, raw = false, tamper = false, age = 0, type = "order.paid") {
  const body = JSON.stringify({ type, data }, null, 2);
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const encoder = new TextEncoder();
  const bytes = raw ? encoder.encode(secret) : Uint8Array.from(atob(secret.slice(6)), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const delivery = crypto.randomUUID();
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${delivery}.${timestamp}.${body}`));
  const signature = btoa(String.fromCharCode(...new Uint8Array(mac)));
  const bindings = { ...env, POLAR_WEBHOOK_SECRET: secret, BILLING_WEBHOOK_SECRET: "unused" };
  return worker.fetch(new Request("https://clearintake.example/api/v1/webhooks/billing", {
    method: "POST",
    body: tamper ? body + " " : body,
    headers: {
      "webhook-id": delivery,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,bad v1,${signature}`,
    },
  }), bindings, createExecutionContext());
}

describe("Polar Standard Webhooks", () => {
  it.each([false, true])("accepts whsec_ signatures (raw secret %s) without upgrading the demo", async raw => {
    const response = await deliver({ id: "demo", product_id: POLAR_PRODUCT_ID }, raw);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect((await overview("ws-clearintake-demo")).entitlement.planTier).toBe("free");
  });

  it("ignores other products before applying workspace metadata", async () => {
    const response = await deliver({ product_id: "other", metadata: { workspace_id: "ws-other" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: true });
    expect((await overview("ws-other")).entitlement.planTier).toBe("free");
  });

  it("checks integrity and freshness even for ignored products", async () => {
    expect((await deliver({ product_id: "other" }, false, true)).status).toBe(401);
    expect((await deliver({}, false, false, 600)).status).toBe(401);
  });

  it("does not grant Pro on unpaid checkouts", async () => {
    const response = await deliver({
      product_id: POLAR_PRODUCT_ID, metadata: { workspace_id: "ws-pending" }, status: "open",
    }, false, false, 0, "checkout.created");
    expect(response.status).toBe(200);
    expect((await overview("ws-pending")).entitlement.planTier).toBe("free");
  });

  it("rejects historical Polar grants missing a receipt", async () => {
    expect((await deliver({ product_id: POLAR_PRODUCT_ID, metadata: { workspace_id: "ws-invalid" } })).status).toBe(400);
    expect((await overview("ws-invalid")).entitlement.planTier).toBe("free");
  });

  it("uses workspace metadata for a matching order", async () => {
    const response = await deliver({ id: "paid", product_id: POLAR_PRODUCT_ID, metadata: { workspace_id: "ws-order" } });
    expect(response.status).toBe(200);
    expect((await overview("ws-order")).entitlement.planTier).toBe("pro_polar");
  });
});

function overview(id: string) {
  return env.INTAKE_PORTAL_DO.getByName(id).getWorkspaceOverview(id);
}

const scope = {
  organization_id: "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab",
  benefit_id: "faee8b7a-3191-4bc0-bd26-061991dc0921",
};
function activate(workspaceId: string) {
  return worker.fetch(new Request("https://clearintake.example/api/v1/billing/activate-license", {
    method: "POST",
    body: JSON.stringify({ workspaceId, licenseKey: " CINT-test " }),
  }), env, createExecutionContext());
}

describe("Standalone license activation", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("validates the scoped key and persists Pro without exposing the key", async () => {
    const validate = vi.fn(async (url: string, init: RequestInit) => {
      // Let workerd validate the real request options before simulating Polar.
      const request = new Request(url, init);
      expect(request.redirect).toBe("manual");
      return Response.json({ ...scope, customer_id: "licensed", status: "granted" });
    });
    vi.stubGlobal("fetch", validate);
    const response = await activate("ws-license");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("CINT-test");
    expect(validate).toHaveBeenCalledWith("https://api.polar.sh/v1/customer-portal/license-keys/validate",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ key: "CINT-test", ...scope }) }));
    expect((await activate("ws-second")).status).toBe(400);
    expect((await overview("ws-license")).entitlement).toMatchObject({
      planTier: "pro_polar", billingProvider: "polar", monthlyTokenCap: 1500000,
    });
  });

  it("rejects shared and monday workspaces before contacting Polar", async () => {
    const validate = vi.fn();
    vi.stubGlobal("fetch", validate);
    for (const id of ["monday-123", "ws-clearintake-demo"]) expect((await activate(id)).status).toBe(400);
    expect(validate).not.toHaveBeenCalled();
  });

  it("fails closed for revoked, mismatched and unavailable licenses", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ ...scope, status: "revoked" }))
      .mockResolvedValueOnce(Response.json({ ...scope, status: "granted", benefit_id: "other" }))
      .mockResolvedValueOnce(Response.json({ ...scope, status: "granted" }))
      .mockRejectedValueOnce(new Error("offline")));
    for (const status of [400, 400, 400, 503]) expect((await activate("ws-invalid")).status).toBe(status);
    expect((await overview("ws-invalid")).entitlement.planTier).toBe("free");
  });
});

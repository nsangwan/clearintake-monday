import { createExecutionContext, reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { POLAR_PRODUCT_ID } from "../src/polar";

const endpoint = "https://clearintake.example/api/webhooks/polar";
const product = { product_id: POLAR_PRODUCT_ID };
const plain = "test-secret";
const workspace = "ws-webhook";
const metadata = { workspace_id: workspace };
const subscription = { ...product, id: "sub", status: "active" };

function post(body: string, headers: HeadersInit = {}, secret = plain, vars = {}) {
  const bindings = { ...env, POLAR_WEBHOOK_SECRET: secret, ...vars };
  return worker.fetch(new Request(endpoint, { method: "POST", body, headers }), bindings, createExecutionContext());
}

function sign(body: string, age = 0, delivery = crypto.randomUUID() as string) {
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const mac = createHmac("sha256", plain).update(`${delivery}.${timestamp}.${body}`).digest("base64");
  return { "webhook-id": delivery, "webhook-timestamp": timestamp, "webhook-signature": "v1,bad v1," + mac };
}

async function send(type: string, data: object, delivery?: string) {
  const body = JSON.stringify({ type, data }, null, 2);
  expect((await post(body, sign(body, 0, delivery))).status).toBe(200);
}

async function plan() {
  return (await env.INTAKE_PORTAL_DO.getByName(workspace).getWorkspaceOverview(workspace)).entitlement.planTier;
}

describe("Polar webhook (local in-memory bindings)", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await reset();
  });

  it.each(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"])("rejects %s", async method => {
    const response = await worker.fetch(new Request(endpoint, { method }), env, createExecutionContext());
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });

  it("bounds actual bytes before authentication", async () => {
    expect((await post("a".repeat(262144))).status).toBe(401);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(262144));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    const request = new Request(endpoint, { method: "POST", body });
    expect(request.headers.has("content-length")).toBe(false);
    expect((await worker.fetch(request, env, createExecutionContext())).status).toBe(413);
  });

  it("requires all Standard headers, configured secret, intact bytes and fresh timestamps", async () => {
    const headers = sign("{}");
    for (const name of Object.keys(headers)) {
      const partial = new Headers(headers);
      partial.delete(name);
      expect((await post("{}", partial)).status).toBe(401);
    }
    for (const age of [-305, 305]) expect((await post("{}", sign("{}", age))).status).toBe(401);
    expect((await post("{}", headers, "")).status).toBe(401);
    expect((await post("{} ", headers)).status).toBe(401);
    expect((await post("{}", { ...headers, "webhook-signature": headers["webhook-signature"].replaceAll("v1,", "v2,") })).status).toBe(401);
    expect((await post("{", sign("{"))).status).toBe(400);
    expect((await post("{}", headers, "whsec_" + btoa(plain))).status).toBe(200);
  });

  it("ignores missing, conflicting and unrelated products, and pending subscriptions", async () => {
    for (const data of [{}, { product_id: "other" }, { ...product, product: { id: "other" } }]) {
      await send("order.paid", { ...data, id: "o", metadata });
    }
    await send("subscription.created", { ...subscription, metadata, status: "incomplete" });
    const body = JSON.stringify({ type: "order.paid", data: { ...product, id: "o", metadata } });
    await post(body, sign(body), plain, { POLAR_PRODUCT_PRO_ID: "different" });
    expect(await plan()).toBe("free");
    expect((await env.POLAR_ENTITLEMENTS.list()).keys).toHaveLength(0);
  });

  it("fulfills metadata-free orders via validated customer, without persisting email or replaying refunds", async () => {
    const data = { ...product, id: "o", customer: { id: "buyer", email: "private@example.org" } };
    await send("order.paid", data, "paid");
    await send("order.paid", data, "paid");
    const record = await env.POLAR_ENTITLEMENTS.get("order:o");
    expect(record).not.toContain("private");
    expect(JSON.parse(record!)).toMatchObject({ active: true, customer: "buyer" });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
      organization_id: "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab",
      benefit_id: "faee8b7a-3191-4bc0-bd26-061991dc0921", status: "granted", customer_id: "buyer",
    }));
    const activation = await worker.fetch(new Request("https://clearintake.example/api/v1/billing/activate-license", {
      method: "POST", body: JSON.stringify({ workspaceId: workspace, licenseKey: "CINT-test" }),
    }), env, createExecutionContext());
    expect(activation.status).toBe(200);
    expect(await plan()).toBe("pro_polar");
    await send("order.refunded", { ...product, id: "o" });
    await send("order.paid", data);
    expect(await plan()).toBe("free");
    expect(await env.POLAR_ENTITLEMENTS.get("order:o", "json")).toMatchObject({ active: false });
  });

  it("keeps access through scheduled cancellation, then permanently revokes linked purchases", async () => {
    await send("subscription.created", { ...subscription, metadata });
    await send("subscription.active", subscription);
    const scheduled = { ...subscription, cancel_at_period_end: true, current_period_end: "2099-01-01T00:00:00Z" };
    await send("subscription.updated", scheduled);
    await send("subscription.canceled", scheduled);
    expect(await plan()).toBe("pro_polar");
    expect(await env.POLAR_ENTITLEMENTS.get("subscription:sub", "json")).toMatchObject({ expires: Date.parse(scheduled.current_period_end) });
    await send("subscription.revoked", subscription);
    await send("subscription.active", { ...subscription, metadata });
    await send("order.paid", { ...product, id: "renewal", subscription_id: "sub", metadata });
    expect(await plan()).toBe("free");
  });

  it("expires scheduled access even if the final webhook is delayed", async () => {
    await send("subscription.active", { ...subscription, metadata });
    await send("subscription.updated", {
      ...subscription, cancel_at_period_end: true, current_period_end: "2099-01-01T00:00:00Z",
    });
    await runInDurableObject(env.INTAKE_PORTAL_DO.getByName(workspace), async (_, ctx) => {
      expect(ctx.storage.kv.get("polarExpiry")).toBe(Date.parse("2099-01-01T00:00:00Z"));
      ctx.storage.kv.put("polarExpiry", Date.now() - 1);
    });
    expect(await plan()).toBe("free");
  });

  it("does not grant for a cancellation without an existing subscription", async () => {
    await send("subscription.canceled", { ...subscription, metadata, cancel_at_period_end: true });
    expect(await plan()).toBe("free");
  });

  it("handles immediate cancellation and out-of-order refunds without disabling a replacement purchase", async () => {
    await send("subscription.active", { ...subscription, metadata });
    expect(await plan()).toBe("pro_polar");
    await send("subscription.canceled", subscription);
    expect(await plan()).toBe("free");
    await send("order.refunded", { ...product, id: "old" });
    await send("order.paid", { ...product, id: "old", metadata });
    expect(await plan()).toBe("free");
    await send("order.paid", { ...product, id: "new", metadata });
    await send("subscription.revoked", subscription);
    expect(await plan()).toBe("pro_polar");
  });
});

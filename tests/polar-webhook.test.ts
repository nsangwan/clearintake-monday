import { createExecutionContext, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { POLAR_PRODUCT_ID } from "../src/polar";

const endpoint = "https://clearintake.pistacks.com/api/webhooks/polar";
const product = { product_id: POLAR_PRODUCT_ID };
const paidOrder = { ...product, paid: true, status: "paid", total_amount: 4900 };
const first = crypto.randomUUID();
const second = crypto.randomUUID();
const plain = "test-secret";
const workspace = "ws-webhook";
const metadata = { workspace_id: workspace };
const subscription = { ...product, id: "sub", status: "active" };

function post(body: string, headers: HeadersInit = {}, secret = plain, vars = {}) {
  const bindings = { ...env, POLAR_WEBHOOK_SECRET: secret, ...vars };
  return worker.fetch(new Request(endpoint, { method: "POST", body, headers }), bindings, createExecutionContext());
}

function sign(body: string, age = 0, delivery = crypto.randomUUID() as string, secret = plain) {
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const mac = createHmac("sha256", secret).update(`${delivery}.${timestamp}.${body}`).digest("base64");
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

  it("queues distinct orders on one subscription exactly once across concurrent retries", async () => {
    const ledger = env.POLAR_LEDGER.getByName("clearintake");
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
    await Promise.all(["one", "one", "two"].map(delivery =>
      send("order.paid", { ...paidOrder, id: first, subscription_id: "sub" }, delivery)));
    await send("order.paid", { ...paidOrder, id: second, subscription_id: "sub" });
    expect(spy).not.toHaveBeenCalled();
    expect(await runDurableObjectAlarm(ledger)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    for (const [url, init] of spy.mock.calls) {
      expect(url).toBe("https://ops.pistacks.com/v1/event");
      expect(init?.redirect).toBe("manual");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        app: "clearintake-monday", kind: "funnel", stage: "checkout_paid", isBot: false,
        order_id: expect.stringMatching(new RegExp("^(" + first + "|" + second + ")$")), totalAmountCents: 4900,
      });
    }
    await send("order.paid", { ...paidOrder, id: first, subscription_id: "sub" });
    expect(await runDurableObjectAlarm(ledger)).toBe(false);
  });

  it("keeps incomplete, internal, test and discounted orders out of Ops", async () => {
    for (const change of [
      { id: "bad" }, { paid: false }, { paid: undefined }, { status: "pending" },
      { total_amount: 0 }, { total_amount: -1 }, { total_amount: 0.5 }, { total_amount: "4900" },
      { total_amount: undefined }, { metadata: { internal: "true" } }, { environment: "sandbox" },
      { is_test: true }, { customer: { email: "qa@pistacks.com" } }, { discount: { basis_points: 10000 } },
    ]) await send("order.paid", { ...paidOrder, id: crypto.randomUUID(), ...change });
    const body = JSON.stringify({ type: "order.paid", data: { ...paidOrder, id: first } });
    expect((await post(body, { ...sign(body), "x-pistack-internal": "1" })).status).toBe(200);
    const preview = new Request("https://clearintake.example/api/webhooks/polar", {
      method: "POST", body, headers: { ...sign(body), "x-ops-telemetry-test": "1" },
    });
    expect((await worker.fetch(preview, { ...env, POLAR_WEBHOOK_SECRET: plain } as Env, createExecutionContext())).status).toBe(200);
    expect(await runDurableObjectAlarm(env.POLAR_LEDGER.getByName("clearintake"))).toBe(false);
  });

  it("recovers failed Ops delivery without replaying fulfillment", async () => {
    const ledger = env.POLAR_LEDGER.getByName("clearintake");
    const spy = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    const data = { ...paidOrder, id: first, product: { id: POLAR_PRODUCT_ID }, metadata };
    const body = JSON.stringify({ type: "order.paid", data });
    expect((await post(body, { ...sign(body), "user-agent": "Polar webhook bot" })).status).toBe(200);
    for (let i = 0; i < 3; i++) {
      expect(await runDurableObjectAlarm(ledger)).toBe(true);
      expect(await plan()).toBe("pro_polar");
      expect(await env.POLAR_ENTITLEMENTS.get("order:" + first, "json")).toMatchObject({ active: true });
    }
    expect(spy).toHaveBeenCalledTimes(3);
    const keys = spy.mock.calls.map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
    expect(keys[0]).toBe(createHash("sha256").update("clearintake-monday:paid:order:" + first).digest("hex"));
    for (const [, init] of spy.mock.calls) {
      expect(JSON.parse(String(init?.body))).toMatchObject({ stage: "checkout_paid", isBot: false });
    }
    expect(new Set(keys).size).toBe(1);
    expect(await runDurableObjectAlarm(ledger)).toBe(false);
  });

  it("handles UTF-8 and decoded secrets with multiple v1 signatures and ignores unknown events", async () => {
    const body = JSON.stringify({ type: "future.event", data: { ...product, metadata } });
    const secret = "clé-支付";
    const headers = sign(body, 0, "utf8", secret);
    headers["webhook-signature"] = "v1," + btoa("x".repeat(32)) + " " + headers["webhook-signature"];
    for (const key of [secret, "whsec_" + Buffer.from(secret).toString("base64")]) {
      expect((await post(body, headers, key)).status).toBe(200);
    }
    for (const timestamp of ["NaN", "1e9", "9".repeat(400), "-1"]) {
      expect((await post(body, { ...headers, "webhook-timestamp": timestamp }, secret)).status).toBe(401);
    }
    expect(await plan()).toBe("free");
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
    expect(await env.POLAR_LEDGER.getByName("clearintake").lookup("subscription:sub")).toBeNull();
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
    const ledger = env.POLAR_LEDGER.getByName("clearintake");
    await runInDurableObject(ledger, async (_, ctx) => {
      const record = ctx.storage.kv.get<object>("subscription:sub");
      ctx.storage.kv.put("subscription:sub", { ...record, expires: Date.now() - 1 });
    });
    expect(await ledger.lookup("subscription:sub")).toBeNull();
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

  it("rejects empty signatures quietly and ignores unrelated configured products", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    expect((await post("{}", { ...sign("{}"), "webhook-signature": "" })).status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
    const body = JSON.stringify({ type: "order.paid", data: { id: "x", metadata, product_id: "foreign" } });
    await post(body, sign(body), plain, { POLAR_PRODUCT_OTHER_ID: "foreign" });
    expect(await plan()).toBe("free");
  });

  it("reads assigned receipts from the ledger only with a signed lookup, even without KV", async () => {
    const body = JSON.stringify({ action: "lookup", receipt: "order:receipt" });
    const lookup = (headers: HeadersInit, path = "entitlements/lookup") => {
      const bindings = { ...env, BILLING_WEBHOOK_SECRET: plain };
      return worker.fetch(new Request("https://clearintake.example/api/v1/" + path, {
        method: "POST", body, headers,
      }), bindings, createExecutionContext());
    };
    expect((await lookup({})).status).toBe(401);
    expect((await lookup(sign(body), "entitlements")).status).toBe(400);
    expect(await (await lookup(sign(body))).json()).toEqual({ active: false });
    await send("order.paid", { ...product, id: "receipt", subscription_id: "sub", custom_field_data: metadata });
    await env.POLAR_ENTITLEMENTS.delete("subscription:sub");
    const result = await lookup(sign(body));
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ active: true, assigned: true, expires: null });
    expect(await plan()).toBe("pro_polar");
    await send("order.refunded", { ...product, id: "receipt" });
    expect(await (await lookup(sign(body))).json()).toEqual({ active: false });
    expect(await plan()).toBe("free");
  });

  it("applies purchased AI headroom, then restores Free without allowing public resets", async () => {
    const stub = env.INTAKE_PORTAL_DO.getByName(workspace);
    const claim = await stub.claimStandaloneWorkspace({ workspaceId: workspace });
    expect(claim.ok).toBe(true);
    const sessionToken = claim.ok ? claim.sessionToken : "";
    await stub.setMonthlyTokenCap({ workspaceId: workspace, monthlyTokenCap: 150000, simulatedTokensUsed: 160000 });
    const budget = async () => {
      const res = await worker.fetch(new Request(`https://clearintake.example/api/v1/workspace/${workspace}/token-cap`, {
        method: "POST",
        headers: { "X-Reviewer-Token": sessionToken },
        body: JSON.stringify({ monthlyTokenCap: 9999999, simulatedTokensUsed: 0 }),
      }), env, createExecutionContext());
      return (await res.json<{ tokenBudget: object }>()).tokenBudget;
    };
    expect(await budget()).toMatchObject({ exhausted: true, monthlyTokenCap: 150000 });
    await send("subscription.active", { ...subscription, metadata });
    expect(await budget()).toMatchObject({ exhausted: false, monthlyTokenCap: 1500000, totalTokens: 160000 });
    await send("subscription.revoked", subscription);
    expect(await budget()).toMatchObject({ exhausted: true, monthlyTokenCap: 150000 });
  });

  it("remembers a cancellation delivered before activation and ignores delayed updates", async () => {
    const end = "2099-02-01T00:00:00Z";
    await send("subscription.canceled", { ...subscription, cancel_at_period_end: true, ends_at: end, modified_at: "2026-02-01" });
    expect(await plan()).toBe("free");
    await send("subscription.active", { ...subscription, metadata, modified_at: "2026-01-01" });
    await send("subscription.updated", { ...subscription, modified_at: "2026-01-02" });
    expect(await plan()).toBe("pro_polar");
    expect(await env.POLAR_LEDGER.getByName("clearintake").lookup("subscription:sub")).toMatchObject({ expires: Date.parse(end) });
  });

  it("links a refund that arrived before its order to the subscription", async () => {
    await send("order.refunded", { ...product, id: "receipt" });
    await send("order.paid", { ...product, id: "receipt", subscription_id: "sub", metadata });
    await send("subscription.active", { ...subscription, metadata });
    expect(await plan()).toBe("free");
  });

  it("assigns a delayed order without clearing a newer cancellation or losing its refund alias", async () => {
    await send("subscription.active", { ...subscription, modified_at: "2026-01-02" });
    await send("subscription.canceled", { ...subscription, cancel_at_period_end: true,
      modified_at: "2026-01-03", ends_at: "2099-03-01" });
    await send("order.paid", { ...product, metadata, subscription_id: "sub", id: "late", modified_at: "2026-01-01" });
    expect(await plan()).toBe("pro_polar");
    expect(await env.POLAR_LEDGER.getByName("clearintake").lookup("order:late")).toMatchObject({ expires: Date.parse("2099-03-01") });
    await send("order.refunded", { ...product, id: "late" });
    expect(await plan()).toBe("free");
  });

  it("revokes the original workspace and customer when the refund first supplies a subscription", async () => {
    await send("order.paid", { ...product, metadata, id: "early", customer_id: "buyer" });
    expect(await plan()).toBe("pro_polar");
    await send("order.refunded", { ...product, id: "early", subscription_id: "sub" });
    expect(await plan()).toBe("free");
    const ledger = env.POLAR_LEDGER.getByName("clearintake");
    expect(await ledger.lookup("order:early")).toBeNull();
    expect(await ledger.activate("buyer", workspace, null)).toBeNull();
  });

  it("does not let a delayed older purchase replace the current workspace subscription", async () => {
    await send("subscription.active", { ...subscription, metadata, modified_at: "2026-03-02" });
    await send("order.paid", { ...product, metadata, id: "older", modified_at: "2026-03-01" });
    await send("order.refunded", { ...product, id: "older" });
    expect(await plan()).toBe("pro_polar");
  });
});

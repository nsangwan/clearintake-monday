import { DurableObject } from "cloudflare:workers";
import { verifyStandardWebhook } from "./crypto";
import { PRODUCTION_HOSTS, sendPolarPayment, shouldSkipTelemetry, type PolarPayment } from "./telemetry";
import { POLAR_PRODUCT_ID } from "./polar";

type Event = {
  delivery: string;
  purchase: string;
  order?: string;
  payment?: PolarPayment;
  customer?: string;
  workspace?: string;
  action: "grant" | "schedule" | "revoke";
  expires: number | null;
  time: number;
};

type RecordState = {
  active: boolean;
  expires: number | null;
  time: number;
  workspace?: string;
  customer?: string;
};

function id(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

function nonProduction(fields: Record<string, unknown> | null | undefined) {
  return Object.entries(fields ?? {}).some(([key, value]) => {
    const flag = key.replace(/[_-]/g, "").toLowerCase();
    if (/^(is)?(internal|sandbox|test|synthetic|qa)(mode|order|purchase|event)?$/.test(flag)) {
      return value != null && !/^(false|0)$/i.test(String(value));
    }
    if (["live", "livemode", "production", "isproduction"].includes(flag)) return value !== true;
    if (["environment", "env", "mode"].includes(flag)) return !/^(production|live)$/i.test(String(value));
    return false;
  });
}

export async function receivePolar(env: Env & { POLAR_WEBHOOK_SECRET?: string }, request: Request, bytes: Uint8Array) {
  const { headers } = request;
  if (!await verifyStandardWebhook(env.POLAR_WEBHOOK_SECRET ?? "", headers, bytes)) {
    return new Response(null, { status: 401 });
  }
  let payload;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return new Response(null, { status: 400 });
  }
  const type = payload?.type;
  const data = payload?.data;
  const ignored = Response.json({ ok: true, ignored: true });
  if (!["order.paid", "order.refunded", "subscription.created", "subscription.active",
        "subscription.updated", "subscription.canceled", "subscription.revoked"].includes(type)) return ignored;

  const configured = (env as Env & { POLAR_PRODUCT_PRO_ID?: string }).POLAR_PRODUCT_PRO_ID?.trim();
  const product = data?.product_id ?? data?.product?.id;
  if (product !== (configured || POLAR_PRODUCT_ID) ||
      (data.product?.id != null && data.product.id !== product)) return ignored;

  const order = type.startsWith("order.");
  const source = id(data.id);
  const sub = order ? data.subscription_id ?? data.subscription?.id : source;
  if (!source || (sub != null && !id(sub)) ||
      (order && data.subscription?.id != null && data.subscription.id !== sub) ||
      (data.customer_id != null && data.customer?.id != null && data.customer_id !== data.customer.id)) return new Response(null, { status: 400 });

  let action: Event["action"] = "grant";
  let expires = null;
  if (type === "order.refunded" || type === "subscription.revoked" ||
      (!order && (data.ended_at || ["revoked", "unpaid", "incomplete_expired"].includes(data.status)))) {
    action = "revoke";
  } else if (!order && data.cancel_at_period_end === true) {
    expires = Date.parse(data.ends_at ?? data.current_period_end);
    if (!Number.isFinite(expires)) expires = null;
    action = expires === null || expires <= Date.now() ? "revoke" : "schedule";
  } else if (!order && (type === "subscription.canceled" || data.status === "canceled")) {
    action = "revoke";
  } else if (order ? data.paid === false || (data.status && data.status !== "paid")
                   : data.status ? data.status !== "active" : type !== "subscription.active") {
    return ignored;
  }

  // Only signed orders for the live product can enter the Ops outbox.
  const url = new URL(request.url);
  const payment = type === "order.paid" && data.paid === true && data.status === "paid" &&
    product === POLAR_PRODUCT_ID && url.protocol === "https:" && PRODUCTION_HOSTS.has(url.hostname) &&
    !shouldSkipTelemetry(request) && ![Object.fromEntries(url.searchParams), payload, payload.metadata,
      data, data.metadata, data.customer, data.customer?.metadata, data.product, data.subscription,
      data.subscription?.metadata, data.discount?.metadata].some(nonProduction) &&
    (data.order_id == null || data.order_id === source) &&
    !/@(?:[^@.]+\.)*(?:pistacks\.com|preps\.in|example\.(?:com|org|net))$/i.test(data.customer?.email ?? data.customer_email ?? "") &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(source) &&
    Number.isSafeInteger(data.total_amount) && data.total_amount > 0 &&
    !(data.discount?.basis_points >= 10000 || data.discount?.percentage >= 100 ||
      (data.subtotal_amount > 0 && data.discount_amount >= data.subtotal_amount))
      ? { order_id: source, totalAmountCents: data.total_amount } : undefined;

  const workspace = data.metadata?.workspace_id ?? data.metadata?.workspaceId ?? data.custom_field_data?.workspace_id;
  await env.POLAR_LEDGER.getByName("clearintake").apply({
    payment,
    delivery: headers.get("webhook-id")!,
    purchase: sub ? `subscription:${sub}` : `order:${source}`,
    order: order ? source : undefined,
    customer: id(data.customer_id ?? data.customer?.id),
    workspace: typeof workspace === "string" && /^[A-Za-z0-9._:-]{3,80}$/.test(workspace) &&
      !/^(monday-|ws-clearintake-demo$|ws-default$)/i.test(workspace) ? workspace : undefined,
    action, expires,
    time: Date.parse(data.modified_at) || Date.parse(payload.timestamp) || Number(headers.get("webhook-timestamp")) * 1000,
  });
  return Response.json({ ok: true });
}

// Serialize transitions because KV reads may lag writes. Keep terminal records indefinitely.
// A delivery is complete only after both workspace and KV writes succeed.
export class PolarLedger extends DurableObject<Env> {
  async apply(event: Event) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const db = this.ctx.storage.kv;
      const delivery = "delivery:" + event.delivery;
      if (db.get(delivery)) return;
      const alias = event.order && "alias:" + event.order;
      const prior = alias && db.get<string>(alias);
      const key = prior?.startsWith("subscription:") ? prior : event.purchase;
      // A subscription ID may first appear on a refund, or after a refund.
      // Preserve the original assignment across retries, even after the alias changes.
      const orderKey = event.order && "order:" + event.order;
      const original = orderKey && orderKey !== key ? db.get<RecordState>(orderKey) : undefined;
      if (original && orderKey) {
        if (!original.active) event.action = "revoke";
        if (original.workspace) {
          await this.syncWorkspace(original.workspace, orderKey, { ...original, active: false, customer: undefined });
        }
        event.workspace = original.workspace ?? event.workspace;
        event.customer = original.customer ?? event.customer;
        if (original.active) {
          await this.env.POLAR_ENTITLEMENTS.put(orderKey, JSON.stringify({ active: false, expires: null }));
        }
        if (original.customer && db.get("customer:" + original.customer) === orderKey) {
          db.put("customer:" + original.customer, key);
        }
        db.delete(orderKey);
      }
      if (alias) db.put(alias, key);
      const old = db.get<RecordState>(key);
      if (old && event.action !== "revoke") {
        if (!old.active || (old.expires !== null && old.expires <= Date.now())) return;
        // Older receipts may fill missing identity fields but cannot change newer billing terms.
        if (old.time > event.time || (old.expires !== null && (event.order || old.time === event.time))) {
          event.action = old.expires === null ? "grant" : "schedule";
          event.expires = old.expires;
          event.time = old.time;
        }
      }
      // Keep an early cancellation without granting until payment is confirmed.
      const pendingKey = "pending:" + key;
      const pending = db.get<Event>(pendingKey);
      if (event.action === "schedule" && !old) {
        if (!pending || pending.time < event.time) db.put(pendingKey, event);
        return;
      }
      if (pending && event.action === "grant" && (event.order || pending.time >= event.time)) {
        event = { ...pending, payment: event.payment, order: event.order, workspace: pending.workspace ?? event.workspace, customer: pending.customer ?? event.customer };
      }
      db.delete(pendingKey);

      const customer = old?.customer ?? event.customer;
      const bound = customer ? db.get<string>("workspace:" + customer) : undefined;
      const workspace = old?.workspace ?? bound ?? event.workspace;
      const state: RecordState = {
        customer, workspace, active: event.action !== "revoke",
        expires: event.action === "schedule" ? event.expires ?? old?.expires ?? null : null,
        time: event.time,
      };
      db.put(key, state);
      if (customer) {
        const current = db.get<string>("customer:" + customer);
        if (!current || (state.active && (db.get<RecordState>(current)?.time ?? 0) <= state.time)) {
          db.put("customer:" + customer, key);
        }
      }
      if (workspace) {
        const latest = db.get<{ key: string; time: number }>("latest:" + workspace);
        if (!state.active || !latest || latest.key === key || latest.time <= state.time) {
          if (state.active) db.put("latest:" + workspace, { key, time: state.time });
          await this.syncWorkspace(workspace, key, state);
        }
      }
      // Several events can describe one payment within KV's per-key write interval.
      const snapshot = JSON.stringify({ active: state.active, expires: state.expires, customer });
      if (db.get("published:" + key) !== snapshot) {
        await this.env.POLAR_ENTITLEMENTS.put(key, snapshot);
        db.put("published:" + key, snapshot);
      }
      const payment = event.payment;
      const paid = payment && state.active && (state.expires === null || state.expires > Date.now())
        ? "paid:order:" + payment.order_id : undefined;
      // Arm before committing the delivery. A crash can leave a harmless empty alarm,
      // but cannot leave an acknowledged payment without a recovery path.
      const storage = this.ctx.storage;
      if (paid && !db.get(paid) && await storage.getAlarm() === null) {
        await storage.setAlarm(Date.now() + 5000);
      }
      storage.transactionSync(() => {
        if (paid && !db.get(paid)) {
          db.put(paid, true);
          db.put("ops:" + Date.now() + ":" + paid, payment);
        }
        db.put(delivery, true);
      });
    });
  }

  async alarm() {
    const storage = this.ctx.storage;
    const db = storage.kv;
    const batch = [...db.list<PolarPayment | string>({ prefix: "ops:", limit: 5 })];
    if (!batch.length) return;
    // Only the alarm sends. Pre-arm recovery even for a reset during outbound I/O.
    await storage.setAlarm(Date.now() + 60000);
    await Promise.all(batch.map(async ([key, payment]) => {
      // Legacy string entries have no amount or production evidence.
      if (typeof payment === "string") {
        db.delete(key);
        return;
      }
      const sent = await sendPolarPayment(payment);
      storage.transactionSync(() => {
        db.delete(key);
        // Move failures behind newer payments so one outage cannot starve the queue.
        if (!sent) db.put("ops:" + Date.now() + ":paid:order:" + payment.order_id, payment);
      });
    }));
    if (![...db.list({ prefix: "ops:", limit: 1 })].length) await storage.deleteAlarm();
  }

  lookup(receipt: string) {
    const db = this.ctx.storage.kv;
    const key = receipt.startsWith("order:") ? db.get<string>("alias:" + receipt.slice(6)) ?? receipt : receipt;
    const state = db.get<RecordState>(key);
    if (!state?.active || (state.expires !== null && state.expires <= Date.now())) return null;
    return { active: true, expires: state.expires, assigned: !!state.workspace };
  }

  private syncWorkspace(workspace: string, key: string, state: RecordState) {
    return this.env.INTAKE_PORTAL_DO.getByName(workspace).syncPolar(workspace, key, state.active, state.expires, state.customer);
  }

  // Polar's validated license supplies the customer ID for checkouts without workspace metadata.
  async activate(customer: string, workspace: string, expires: number | null) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const db = this.ctx.storage.kv;
      const key = db.get<string>("customer:" + customer);
      const state = key && db.get<RecordState>(key);
      if (state && (!state.active || (state.expires !== null && state.expires <= Date.now()) ||
          (state.workspace && state.workspace !== workspace))) return null;
      const previous = db.get<string>("workspace:" + customer);
      if (!state && previous && previous !== workspace) return null;
      db.put("workspace:" + customer, workspace);
      if (key && state) {
        db.put("latest:" + workspace, { key, time: state.time });
        db.put(key, { ...state, workspace });
        return this.syncWorkspace(workspace, key, state);
      }
      // A scoped license can precede the webhook. Bound this provisional grant to one billing cycle.
      const until = Math.min(expires ?? Infinity, Date.now() + 31 * 86400000);
      return this.env.INTAKE_PORTAL_DO.getByName(workspace).syncPolar(workspace, "customer:" + customer, true, until);
    });
  }
}

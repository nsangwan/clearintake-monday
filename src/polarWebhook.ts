import { DurableObject } from "cloudflare:workers";
import { verifyStandardWebhook } from "./crypto";
import { POLAR_PRODUCT_ID } from "./polar";

type Event = {
  delivery: string;
  purchase: string;
  order?: string;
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

export async function receivePolar(env: Env & { POLAR_WEBHOOK_SECRET?: string }, headers: Headers, bytes: Uint8Array) {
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

  const configured = Object.entries(env)
    .filter(([key, value]) => /^POLAR_PRODUCT_\w+_ID$/.test(key) && typeof value === "string" && value.trim())
    .map(([, value]) => String(value).trim());
  const product = data?.product_id ?? data?.product?.id;
  if (!(configured.length ? configured : [POLAR_PRODUCT_ID]).includes(product) ||
      (data.product?.id != null && data.product.id !== product)) return ignored;

  const order = type.startsWith("order.");
  const source = id(data.id);
  const sub = order ? data.subscription_id ?? data.subscription?.id : source;
  if (!source || (sub != null && !id(sub))) return new Response(null, { status: 400 });

  let action: Event["action"] = "grant";
  let expires = null;
  if (type === "order.refunded" || type === "subscription.revoked" ||
      (!order && (data.ended_at || ["revoked", "unpaid", "incomplete_expired"].includes(data.status)))) {
    action = "revoke";
  } else if (!order && data.cancel_at_period_end === true) {
    expires = Date.parse(data.ends_at ?? data.current_period_end);
    if (!Number.isFinite(expires)) expires = null;
    action = expires !== null && expires <= Date.now() ? "revoke" : "schedule";
  } else if (!order && (type === "subscription.canceled" || data.status === "canceled")) {
    action = "revoke";
  } else if (order ? data.paid === false || (data.status && data.status !== "paid")
                   : data.status ? data.status !== "active" : type !== "subscription.active") {
    return ignored;
  }

  const workspace = data.metadata?.workspace_id ?? data.metadata?.workspaceId;
  await env.POLAR_LEDGER.getByName("clearintake").apply({
    delivery: headers.get("webhook-id")!,
    purchase: sub ? `subscription:${sub}` : `order:${source}`,
    order: order ? source : undefined,
    customer: id(data.customer_id ?? data.customer?.id),
    workspace: typeof workspace === "string" && /^[A-Za-z0-9._:-]{3,80}$/.test(workspace) &&
      !/^(monday-|ws-clearintake-demo$|ws-default$)/i.test(workspace) ? workspace : undefined,
    action, expires,
    time: Date.parse(payload.timestamp ?? data.modified_at) || Number(headers.get("webhook-timestamp")) * 1000,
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
      const key = (alias && db.get<string>(alias)) || event.purchase;
      const old = db.get<RecordState>(key);
      if (old && event.action !== "revoke") {
        if (!old.active || old.time > event.time) return;
        if (old.expires !== null && (event.order || old.expires <= Date.now())) return;
      }
      if (event.action === "schedule" && !old) return;

      const customer = old?.customer ?? event.customer;
      const workspace = old?.workspace ?? event.workspace ??
        (customer ? db.get<string>("workspace:" + customer) : undefined);
      const state: RecordState = {
        customer, workspace, active: event.action !== "revoke",
        expires: event.action === "schedule" ? event.expires ?? old?.expires ?? null : null,
        time: event.time,
      };
      if (alias) db.put(alias, key);
      db.put(key, state);
      if (customer && (state.active || !db.get("customer:" + customer))) db.put("customer:" + customer, key);
      if (workspace) await this.syncWorkspace(workspace, key, state);
      // Several events can describe one payment within KV's per-key write interval.
      const snapshot = JSON.stringify({ active: state.active, expires: state.expires, customer });
      if (db.get("published:" + key) !== snapshot) {
        await this.env.POLAR_ENTITLEMENTS.put(key, snapshot);
        db.put("published:" + key, snapshot);
      }
      db.put(delivery, true);
    });
  }

  private syncWorkspace(workspace: string, key: string, state: RecordState) {
    return this.env.INTAKE_PORTAL_DO.getByName(workspace).syncPolar(workspace, key, state.active, state.expires, state.customer);
  }

  // Polar's validated license supplies the customer ID for checkouts without workspace metadata.
  async activate(customer: string, workspace: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const db = this.ctx.storage.kv;
      const key = db.get<string>("customer:" + customer);
      const state = key && db.get<RecordState>(key);
      if (state && (!state.active || (state.expires !== null && state.expires <= Date.now()) ||
          (state.workspace && state.workspace !== workspace))) return null;
      db.put("workspace:" + customer, workspace);
      if (key && state) {
        db.put(key, { ...state, workspace });
        return this.syncWorkspace(workspace, key, state);
      }
      return this.env.INTAKE_PORTAL_DO.getByName(workspace).updateWorkspaceEntitlement({
        workspaceId: workspace, planTier: "pro_polar", billingProvider: "polar",
        billingSubscriptionId: "customer:" + customer,
      });
    });
  }
}

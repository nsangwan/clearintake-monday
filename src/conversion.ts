import { createHash } from "node:crypto";
import { DEFAULT_POLAR_PRO_CHECKOUT_URL } from "./polar";
import { emitOpsTelemetry } from "./telemetry";

export const BILLING_CURRENCIES = ["USD", "EUR", "GBP", "CAD"] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

const ALLOWED_POLAR_HOSTS = new Set(["buy.polar.sh", "sandbox.polar.sh"]);
const INTENT_TIERS = new Set(["pro", "business", "team", "enterprise"]);
const LEAD_PLANS = new Set(["pro", "business", "team", "enterprise", "b2b_invoice"]);
const CURRENCY_SET = new Set<string>(BILLING_CURRENCIES);
const SOURCE_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;
const SINGLE_LINE_RE = /^[^\p{Cc}\p{Zl}\p{Zp}]+$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NOTES_RE = /^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/;

const MAX_INTENT_BYTES = 4 * 1024;
const MAX_LEAD_BYTES = 16 * 1024;

const CONVERSION_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-API-Key, X-Workspace-Id, Mcp-Session-Id",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface SendEmailBinding {
  send(message: {
    from: string;
    to: string;
    replyTo?: string;
    subject: string;
    text: string;
  }): Promise<void>;
}

export type ConversionBindings = Env & {
  INTAKE_EMAIL?: SendEmailBinding;
  INTAKE_LIMIT?: RateLimitBinding;
  INTENT_LIMIT?: RateLimitBinding;
  INTAKE_TO_EMAIL?: string;
  POLAR_CHECKOUT_PRO_URL?: string;
  POLAR_CHECKOUT_BUSINESS_URL?: string;
  POLAR_CHECKOUT_URL?: string;
};

export interface CheckoutConfigResponse {
  checkout: {
    pro: string | null;
    business: string | null;
  };
  currencies: BillingCurrency[];
}

export function validatePolarCheckoutUrl(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      !ALLOWED_POLAR_HOSTS.has(parsed.hostname.toLowerCase()) ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.pathname.length <= 1
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function resolveCheckoutConfig(env: ConversionBindings): CheckoutConfigResponse {
  const proRaw = env.POLAR_CHECKOUT_PRO_URL?.trim() || env.POLAR_CHECKOUT_URL;
  const pro = validatePolarCheckoutUrl(proRaw);
  const business = validatePolarCheckoutUrl(env.POLAR_CHECKOUT_BUSINESS_URL);

  return {
    checkout: { pro, business },
    currencies: [...BILLING_CURRENCIES],
  };
}

/**
 * Resolves the Polar Pro checkout URL for MCP upgrade payloads and discovery endpoints.
 * If an explicit env override is set, it is strictly validated (failing closed to null if invalid).
 * When no override is configured, falls back to the verified live Polar Pro checkout URL.
 */
export function resolvePublicPolarCheckoutUrl(env?: ConversionBindings): string | null {
  const explicitRaw = env?.POLAR_CHECKOUT_PRO_URL?.trim() || env?.POLAR_CHECKOUT_URL?.trim();
  if (explicitRaw) {
    return validatePolarCheckoutUrl(explicitRaw);
  }
  return DEFAULT_POLAR_PRO_CHECKOUT_URL;
}

function respondJson(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: CONVERSION_HEADERS });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Bound request stream even when Content-Length is missing or spoofed.
async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return null;
  }
  const buffer = new Uint8Array(maxBytes);
  let offset = 0;
  const reader = request.body?.getReader();
  if (reader) {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > maxBytes) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, offset);
      offset += value.length;
    }
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
    buffer.subarray(0, offset),
  );
}

function getClientIp(request: Request): string {
  return (
    request.headers.get("CF-Connecting-IP")?.trim() ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

export function handleConfigGet(env: ConversionBindings): Response {
  return respondJson(resolveCheckoutConfig(env), 200);
}

export async function handleIntentPost(
  request: Request,
  env: ConversionBindings,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return respondJson({ ok: false, error: "Use POST to record upgrade intent." }, 405);
  }
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return respondJson({ ok: false, error: "Send a JSON request." }, 415);
  }

  const limiter = env.INTENT_LIMIT ?? env.INTAKE_LIMIT;
  if (!limiter) {
    return respondJson({ ok: false, error: "Intent tracking is temporarily unavailable." }, 503);
  }
  const { success } = await limiter.limit({ key: `intent:${getClientIp(request)}` });
  if (!success) {
    return respondJson({ ok: false, error: "Too many requests. Wait one minute before retrying." }, 429);
  }

  let input: unknown;
  try {
    const raw = await readBoundedBody(request, MAX_INTENT_BYTES);
    if (raw === null) {
      return respondJson({ ok: false, error: "Request body exceeds 4 KB limit." }, 413);
    }
    input = JSON.parse(raw);
  } catch {
    return respondJson({ ok: false, error: "Send valid JSON." }, 400);
  }

  if (!isPlainObject(input)) {
    return respondJson({ ok: false, error: "Send a JSON object payload." }, 422);
  }

  const allowedKeys = new Set(["action", "tier", "source", "currency"]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      return respondJson({ ok: false, error: `Unsupported field: ${key}.` }, 422);
    }
  }

  if (input.action !== "upgrade_click") {
    return respondJson({ ok: false, error: 'Field "action" must be "upgrade_click".' }, 422);
  }

  let tier: string | undefined;
  if (input.tier !== undefined) {
    if (typeof input.tier !== "string" || !INTENT_TIERS.has(input.tier.trim().toLowerCase())) {
      return respondJson({ ok: false, error: "Invalid plan tier." }, 422);
    }
    tier = input.tier.trim().toLowerCase();
  }

  let source: string | undefined;
  if (input.source !== undefined) {
    if (typeof input.source !== "string" || !SOURCE_RE.test(input.source.trim())) {
      return respondJson({ ok: false, error: "Invalid source identifier." }, 422);
    }
    source = input.source.trim();
  }

  let currency: BillingCurrency | undefined;
  if (input.currency !== undefined) {
    if (typeof input.currency !== "string" || !CURRENCY_SET.has(input.currency.trim().toUpperCase())) {
      return respondJson({ ok: false, error: "Currency must be USD, EUR, GBP, or CAD." }, 422);
    }
    currency = input.currency.trim().toUpperCase() as BillingCurrency;
  }

  const contextParts = [source || "studio", tier, currency].filter(Boolean);
  if (request.headers.get("X-PiStack-Internal") !== "1") {
    emitOpsTelemetry(request, ctx, {
      kind: "funnel",
      route: "/api/v1/intent",
      stage: "upgrade_click",
      context: contextParts.join(":"),
      isBot: false,
    });
  }

  return respondJson({ ok: true, recorded: true }, 200);
}

export async function handleLeadPost(
  request: Request,
  env: ConversionBindings,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return respondJson({ ok: false, error: "Use POST to submit an invoice request." }, 405);
  }
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return respondJson({ ok: false, error: "Send a JSON request." }, 415);
  }

  if (!env.INTAKE_LIMIT) {
    return respondJson(
      { ok: false, error: "Invoice requests are temporarily unavailable. Email nitin@pistacks.com directly." },
      503,
    );
  }
  const { success } = await env.INTAKE_LIMIT.limit({ key: `lead:${getClientIp(request)}` });
  if (!success) {
    return respondJson(
      { ok: false, error: "Too many requests. Wait one minute or email nitin@pistacks.com." },
      429,
    );
  }

  let input: unknown;
  try {
    const raw = await readBoundedBody(request, MAX_LEAD_BYTES);
    if (raw === null) {
      return respondJson({ ok: false, error: "Shorten your request to 16 KB or less." }, 413);
    }
    input = JSON.parse(raw);
  } catch {
    return respondJson({ ok: false, error: "Send valid JSON." }, 400);
  }

  if (!isPlainObject(input)) {
    return respondJson({ ok: false, error: "Send a JSON object payload." }, 422);
  }

  // Hidden honeypot check: silently accept with 200 without sending email or emitting lead_intent.
  const honeypot =
    (typeof input.website === "string" && input.website.trim().length > 0) ||
    (typeof input.hp === "string" && input.hp.trim().length > 0);
  if (honeypot) {
    return respondJson(
      {
        ok: true,
        delivered: false,
        nextSteps: "Request received. Watch your inbox for a reply from the ClearIntake team.",
      },
      200,
    );
  }

  const allowedKeys = new Set(["email", "company", "plan", "tier", "currency", "notes", "website", "hp", "source"]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      return respondJson({ ok: false, error: `Unsupported field: ${key}.` }, 422);
    }
  }

  if (
    typeof input.email !== "string" ||
    !SINGLE_LINE_RE.test(input.email) ||
    input.email.trim().length > 254 ||
    !EMAIL_RE.test(input.email.trim())
  ) {
    return respondJson({ ok: false, error: "Enter a valid work email address." }, 422);
  }
  const email = input.email.trim();

  if (
    typeof input.company !== "string" ||
    !SINGLE_LINE_RE.test(input.company) ||
    input.company.trim().length < 1 ||
    input.company.trim().length > 120
  ) {
    return respondJson({ ok: false, error: "Enter a company or firm name (up to 120 characters)." }, 422);
  }
  const company = input.company.trim();

  const rawPlan = input.plan ?? input.tier ?? "pro";
  if (typeof rawPlan !== "string" || !LEAD_PLANS.has(rawPlan.trim().toLowerCase())) {
    return respondJson(
      { ok: false, error: "Select a valid plan (pro, business, team, enterprise, or b2b_invoice)." },
      422,
    );
  }
  const plan = rawPlan.trim().toLowerCase();

  const rawCurrency = input.currency ?? "USD";
  if (typeof rawCurrency !== "string" || !CURRENCY_SET.has(rawCurrency.trim().toUpperCase())) {
    return respondJson({ ok: false, error: "Select a billing currency: USD, EUR, GBP, or CAD." }, 422);
  }
  const currency = rawCurrency.trim().toUpperCase() as BillingCurrency;

  let notes = "";
  if (input.notes !== undefined) {
    if (typeof input.notes !== "string" || input.notes.length > 1000 || !NOTES_RE.test(input.notes)) {
      return respondJson({ ok: false, error: "Keep invoice notes to 1,000 characters or fewer." }, 422);
    }
    notes = input.notes.trim();
  }

  let source: string | undefined;
  if (input.source !== undefined) {
    if (typeof input.source !== "string" || !SOURCE_RE.test(input.source.trim())) {
      return respondJson({ ok: false, error: "Invalid source identifier." }, 422);
    }
    source = input.source.trim();
  }

  const digest = createHash("sha256")
    .update(JSON.stringify([email, company, plan, currency, notes]))
    .digest("hex");
  const referenceId = "ref_" + digest.slice(0, 24);

  const planLabels: Record<string, string> = {
    pro: "ClearIntake Firm Pro ($49/mo)",
    business: "ClearIntake Business",
    team: "ClearIntake Team",
    enterprise: "ClearIntake Enterprise",
    b2b_invoice: "ClearIntake Wise B2B Invoice",
  };
  const planLabel = planLabels[plan] ?? plan;
  const subject = `ClearIntake ${planLabel} Wise B2B invoice request (${referenceId})`;
  const text = [
    subject,
    `Company: ${company}`,
    `Reply to: ${email}`,
    `Plan: ${planLabel}`,
    `Invoice currency (Wise B2B): ${currency}`,
    ...(source ? [`Source: ${source}`] : []),
    "",
    notes,
  ]
    .join("\r\n")
    .trimEnd();

  const query = new URLSearchParams({ subject, body: text }).toString().replaceAll("+", "%20");
  const mailtoHref = "mailto:nitin@pistacks.com?" + query;

  if (request.headers.get("X-PiStack-Internal") === "1") {
    return respondJson(
      {
        ok: true,
        referenceId,
        delivered: false,
        mailtoHref,
        nextSteps: `Internal probe accepted (${referenceId}).`,
      },
      200,
    );
  }

  let delivered = false;
  if (env.INTAKE_EMAIL) {
    try {
      await env.INTAKE_EMAIL.send({
        from: "intake@pistacks.com",
        to: env.INTAKE_TO_EMAIL || "nitin.sngwn@gmail.com",
        replyTo: email,
        subject,
        text,
      });
      delivered = true;
    } catch {
      delivered = false;
    }
  }

  if (!delivered) {
    emitOpsTelemetry(request, ctx, {
      kind: "error",
      route: "/api/v1/lead",
      rule: "lead_email_delivery_failed",
      errorName: "LeadEmailDeliveryError",
      message: `ClearIntake lead email delivery failed (${referenceId})`,
      context: `${plan}:${currency}`,
      isBot: false,
    });
    return respondJson(
      {
        ok: false,
        referenceId,
        delivered: false,
        mailtoHref,
        error: `Could not deliver your invoice request right now (${referenceId}). Use the prepared email link or email nitin@pistacks.com directly.`,
      },
      503,
    );
  }

  emitOpsTelemetry(request, ctx, {
    kind: "funnel",
    route: "/api/v1/lead",
    stage: "lead_intent",
    context: [plan, currency, source].filter(Boolean).join(":"),
    isBot: false,
  });

  return respondJson(
    {
      ok: true,
      referenceId,
      delivered: true,
      mailtoHref,
      nextSteps: `Invoice request sent (${referenceId}). Watch your inbox for a ${currency} Wise invoice from nitin@pistacks.com within 1 business day.`,
    },
    200,
  );
}

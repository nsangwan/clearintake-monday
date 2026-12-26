import { env } from "cloudflare:workers";
import { bytesToHex, sha256Hex } from "./crypto";

export const OPS_INGEST_URL = "https://ops.pistacks.com/v1/ingest";
export const CLEARINTAKE_APP_SLUG = "clearintake-monday";
export const DEFAULT_SENTRY_DSN =
  "https://b3fd1dcd26cddf9f902c90889f5a3044@o4511750465650688.ingest.de.sentry.io/4512593907089488";

// Authenticated Polar orders have no browser or user-agent attribution.
export type PolarPayment = { order_id: string; totalAmountCents: number };

export async function sendPolarPayment(payment: PolarPayment): Promise<boolean> {
  try {
    const result = await fetch("https://ops.pistacks.com/v1/event", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": await sha256Hex(CLEARINTAKE_APP_SLUG + ":paid:order:" + payment.order_id),
      },
      body: JSON.stringify({
        app: CLEARINTAKE_APP_SLUG, kind: "funnel", stage: "checkout_paid",
        order_id: payment.order_id, totalAmountCents: payment.totalAmountCents,
        route: "/api/webhooks/polar", context: "polar:pro", isBot: false,
      }),
    });
    return result.ok;
  } catch {
    return false;
  }
}

const CRAWLER_UA_RE =
  /bot|crawl|spider|slurp|bingpreview|headless|curl|wget|httpie|postman|insomnia|playwright|puppeteer|selenium|phantomjs|webdriver|preview|uptime|monitor|scanner|pagespeed|synthetic|scrapy|libwww|lighthouse|gtmetrix|facebookexternalhit/i;

// HTTP libraries are also normal transports for initialized MCP clients.
const HTTP_LIBRARY_UA_RE = /python|httpx|axios|go-http-client|undici|node-fetch|okhttp/i;

// Local previews without the production secret use an isolate-local random key.
let ipKey: Promise<CryptoKey> | undefined;
export async function hashedIp(request: Request): Promise<string | undefined> {
  const ip = request.headers.get("cf-connecting-ip")?.trim();
  if (!ip) return;
  return telemetryHash(ip);
}

async function telemetryHash(value: string) {
  const encoder = new TextEncoder();
  const secret = (env as Env & { TELEMETRY_HASH_KEY?: string }).TELEMETRY_HASH_KEY;
  ipKey ??= crypto.subtle.importKey("raw", secret ? encoder.encode(secret) : crypto.getRandomValues(new Uint8Array(32)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", await ipKey, encoder.encode(value));
  return bytesToHex(new Uint8Array(mac, 0, 8));
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_RE = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/-]+=*/gi;
const SECRET_RE = /\b(sk|pk|polar|whsec|ghp|apify_api)_[A-Za-z0-9_-]{8,}\b/gi;
const IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const LONG_DIGITS_RE = /\b\d{7,}\b/g;

function scrubTelemetryText(input: string | undefined, maxLen = 500): string {
  if (!input) return "";
  return input
    .replace(BEARER_RE, "$1 [REDACTED_TOKEN]")
    .replace(SECRET_RE, "[REDACTED_KEY]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(IBAN_RE, "[REDACTED_IBAN]")
    .replace(LONG_DIGITS_RE, "[REDACTED_NUM]")
    .slice(0, maxLen);
}

export interface OpsTelemetryEvent {
  kind: "error" | "friction" | "funnel";
  route?: string;
  stage?: "mcp_call" | "real_run" | "checkout_paid" | "upgrade_click" | "lead_intent" | string;
  rule?: string;
  category?: "verifier_fail" | string;
  errorName?: string;
  message?: string;
  stack?: string;
  context?: string;
  toolName?: "initialize" | "tools/list" | "resources/list" | "prompts/list" | "ping" | "verify_business_identifiers" | "verify_statement_month_coverage";
  clientInfo?: { name: string };
  referrer?: string;
  isBot?: boolean;
}

export function sanitizeTelemetryRoute(pathname: string): string {
  if (pathname.startsWith("/p/")) {
    return "/p/:portalToken";
  }
  const portalApi = /^\/api\/v1\/portal\/[^/]+(\/.*)?$/.exec(pathname);
  if (portalApi) {
    return `/api/v1/portal/:token${portalApi[1] ?? ""}`;
  }
  return pathname || "/";
}

export function buildSentryEnvelopeUrl(dsn = DEFAULT_SENTRY_DSN): string | null {
  try {
    const u = new URL(dsn);
    const publicKey = u.username;
    const projectId = u.pathname.replace(/^\/+|\/+$/g, "");
    if (!publicKey || !projectId) return null;
    return `${u.protocol}//${u.host}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7&sentry_client=pistack-worker%2F1.0`;
  } catch {
    return null;
  }
}

function parseV8StackFrames(stack: string | undefined): Array<{
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}> {
  if (!stack) return [];
  const frames: Array<{
    filename: string;
    function: string;
    lineno?: number;
    colno?: number;
    in_app: boolean;
  }> = [];
  for (const rawLine of stack.split("\n")) {
    const m = /^at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/.exec(rawLine.trim());
    if (!m) continue;
    const lineno = Number.parseInt(m[3]!, 10);
    const colno = Number.parseInt(m[4]!, 10);
    const filename = m[2]!.trim();
    frames.push({
      filename,
      function: (m[1] || "<anonymous>").trim(),
      lineno: Number.isFinite(lineno) ? lineno : undefined,
      colno: Number.isFinite(colno) ? colno : undefined,
      in_app: !filename.includes("node_modules"),
    });
  }
  return frames.slice(0, 25).reverse();
}

function buildSentryEnvelopeBody(params: {
  dsn: string;
  app: string;
  kind: "error" | "friction";
  route: string;
  rule: string;
  category?: string;
  errorName?: string;
  message?: string;
  stack?: string;
  context?: string;
}): string {
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const nowIso = new Date().toISOString();
  const scrubbedMsg = scrubTelemetryText(
    params.message || (params.kind === "error" ? "Unhandled Worker error" : params.rule),
    400,
  );
  const scrubbedContext = scrubTelemetryText(params.context, 400);

  const tags: Record<string, string> = {
    app: params.app,
    route: params.route,
    rule: params.rule,
    kind: params.kind,
  };
  if (params.category) {
    tags.category = params.category;
  }

  let eventItem: Record<string, unknown>;
  if (params.kind === "error") {
    const frames = parseV8StackFrames(params.stack);
    eventItem = {
      event_id: eventId,
      timestamp: nowIso,
      platform: "javascript",
      level: "error",
      environment: "production",
      server_name: params.app,
      logger: params.app,
      transaction: params.route,
      tags,
      exception: {
        values: [
          {
            type: params.errorName || "Error",
            value: scrubbedMsg || "Unhandled Worker exception",
            ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
          },
        ],
      },
      ...(scrubbedContext ? { extra: { context: scrubbedContext } } : {}),
    };
  } else {
    eventItem = {
      event_id: eventId,
      timestamp: nowIso,
      platform: "javascript",
      level: "warning",
      environment: "production",
      server_name: params.app,
      logger: params.app,
      transaction: params.route,
      fingerprint: [params.app, "friction", params.rule],
      tags,
      message: {
        formatted: `[${params.app}] ${params.rule}: ${scrubbedMsg}`,
      },
      ...(scrubbedContext ? { extra: { context: scrubbedContext } } : {}),
    };
  }

  const envelopeHeader = JSON.stringify({
    event_id: eventId,
    sent_at: nowIso,
    dsn: params.dsn,
  });
  const itemHeader = JSON.stringify({ type: "event" });
  return `${envelopeHeader}\n${itemHeader}\n${JSON.stringify(eventItem)}\n`;
}

export const PRODUCTION_HOSTS = new Set(["clearintake.pistacks.com", "clearintake.preps.in"]);

export function isCrawlerRequest(request: Request, knownMcpClient = false) {
  const ua = request.headers.get("user-agent") ?? "";
  return CRAWLER_UA_RE.test(ua) || (!knownMcpClient && HTTP_LIBRARY_UA_RE.test(ua)) ||
    !!(request.cf?.botManagement as { verifiedBot?: boolean } | undefined)?.verifiedBot;
}

export function shouldSkipTelemetry(request: Request): boolean {
  const { hostname: host, searchParams } = new URL(request.url);
  if (["x-pistack-qa", "x-preview"].some(name => request.headers.has(name)) ||
      ["qa", "preview", "replay"].some(name => searchParams.has(name)) ||
      searchParams.get("internal") === "1" || /pistackverifier/i.test(request.headers.get("user-agent") ?? "") ||
      ["x-pistack-internal", "x-pistack-synthetic"].some(name => /^(1|true)$/i.test(request.headers.get(name) ?? ""))) {
    return true;
  }
  if (host.endsWith(".example") && request.headers.get("x-ops-telemetry-test") === "1") return false;
  return !PRODUCTION_HOSTS.has(host);
}

function safeReferrer(raw: string | null) {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return url.origin + sanitizeTelemetryRoute(url.pathname);
    }
  } catch {
    // Ignore malformed attribution without dropping the event.
  }
}

const CHECKOUT_COOKIE = "__Host-clearintake_checkout";

export function trackCheckout(request: Request, ctx: ExecutionContext, response: Response) {
  const h = request.headers;
  const ua = h.get("user-agent") ?? "";
  if (response.status !== 307 || request.method !== "GET" || shouldSkipTelemetry(request) ||
      h.get("sec-fetch-mode") !== "navigate" || h.get("sec-fetch-dest") !== "document" ||
      h.get("sec-fetch-user") !== "?1" ||
      h.get("sec-fetch-site") !== "same-origin" ||
      !/^Mozilla\/5\.0\b/i.test(ua) || isCrawlerRequest(request) ||
      ["purpose", "sec-purpose", "x-purpose", "x-moz", "x-request-purpose"].some(name =>
        /prefetch|prerender|preview/i.test(h.get(name) ?? "")) ||
      h.get("cookie")?.split(";").some(pair => pair.trim() === CHECKOUT_COOKIE + "=1")) return;

  emitOpsTelemetry(request, ctx, { kind: "funnel", stage: "upgrade_click", context: "polar:pro" });
  response.headers.append("Set-Cookie", CHECKOUT_COOKIE + "=1; Max-Age=30; HttpOnly; Secure; SameSite=Lax; Path=/");
}

export function emitOpsTelemetry(
  request: Request,
  ctx: ExecutionContext | undefined,
  event: OpsTelemetryEvent,
  successInput?: string,
): void {
  if (shouldSkipTelemetry(request)) {
    return;
  }

  let pathname = "/";
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    pathname = "/";
  }

  const route = event.route ?? sanitizeTelemetryRoute(pathname);
  const ua = request.headers.get("user-agent") || "";
  const knownMcpClient = route === "/mcp" && !!event.clientInfo && event.clientInfo.name !== "unknown";
  const isCrawler = (!knownMcpClient && ua.trim().length < 8) || isCrawlerRequest(request, knownMcpClient);

  const payload = {
    app: CLEARINTAKE_APP_SLUG,
    kind: event.kind,
    route,
    stage: event.stage,
    toolName: event.toolName,
    clientInfo: event.clientInfo,
    rule: event.rule,
    category: event.category,
    errorName: event.errorName,
    message: event.message,
    stack: event.stack,
    context: event.context,
    referrer: route === "/mcp" ? undefined : safeReferrer(event.referrer ?? request.headers.get("referer")),
    isBot: typeof event.isBot === "boolean" ? event.isBot : isCrawler,
  };

  const opsPromise = (async () => {
    const ipHash = event.kind === "funnel" ? await hashedIp(request) : undefined;
    // Ops atomically deduplicates retries across Workers for 30 days.
    // Only a keyed digest leaves this Worker, never the verified input.
    const headers = new Headers({ "Content-Type": "application/json" });
    if (successInput) {
      headers.set("Idempotency-Key", await telemetryHash(JSON.stringify([
        event.stage, event.toolName, ipHash, successInput,
      ])));
    }
    return fetch(OPS_INGEST_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...payload, ipHash }),
    });
  })()
    .then(() => undefined)
    .catch(() => undefined);

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(opsPromise);
  }

  if (event.kind === "error" || event.kind === "friction") {
    const sentryUrl = buildSentryEnvelopeUrl(DEFAULT_SENTRY_DSN);
    if (sentryUrl) {
      const ruleTag =
        event.rule ||
        (event.kind === "error" ? event.errorName || "unhandled_error" : event.category || "verifier_fail");
      const envelope = buildSentryEnvelopeBody({
        dsn: DEFAULT_SENTRY_DSN,
        app: CLEARINTAKE_APP_SLUG,
        kind: event.kind,
        route,
        rule: ruleTag,
        category: event.category,
        errorName: event.errorName,
        message: event.message,
        stack: event.stack,
        context: event.context,
      });
      const sentryPromise = fetch(sentryUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: envelope,
      })
        .then(() => undefined)
        .catch(() => undefined);

      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(sentryPromise);
      }
    }
  }
}

export function reportUnhandledWorkerError(
  request: Request,
  ctx: ExecutionContext | undefined,
  err: unknown,
  contextNote?: string,
): void {
  const errorName = err instanceof Error ? err.name || "Error" : "UnhandledException";
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack || "" : "";

  emitOpsTelemetry(request, ctx, {
    kind: "error",
    rule: `unhandled:${errorName}`,
    errorName,
    message,
    stack,
    context: contextNote,
  });
}

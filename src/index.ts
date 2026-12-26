import { routeAgentRequest } from "agents";
import { extractPdfText, pdfText } from "./statementText";
import { parseXlsxWorkbook } from "./xlsxParser";
import {
  buildAuditHtmlResponse,
  buildClientFollowUpEmail,
  buildComplianceAuditHtml,
  buildMondayImportCsv,
  buildReadinessTrackerXlsx,
} from "./deliverables";
import { getAdvisorTicketSecret, IntakeAdvisorAgent } from "./advisorAgent";
import { projectDocumentRecord, projectPortalSnapshot } from "./pii";
import { capture, excludedRunRequest, forwardFeedback, markedTraffic, samplePortal, sampleDocuments, seeded } from "./evals";
import mondayManifest from "../monday-app-manifest.json";
import {
  type ConversionBindings,
  handleConfigGet,
  handleIntentPost,
  handleLeadPost,
  resolveCheckoutConfig,
  resolvePublicPolarCheckoutUrl,
} from "./conversion";
export { PolarLedger } from "./polarWebhook";
import { receivePolar } from "./polarWebhook";
import { decodeCsv } from "./csv";
import {
  deriveAdvisorRoomId,
  parsePortalTokenRouting,
  sha256Hex,
  signAdvisorTicket,
  verifyAdvisorTicket,
  verifyBillingWebhook,
  verifyMondaySessionJwt,
  verifyStandardWebhook,
} from "./crypto";
import { validatePolarLicense } from "./polar";
import { CHAT_ISLAND_JS, PORTAL_CLIENT_JS, STUDIO_CLIENT_JS } from "./generated/clientBundles";
import {
  buildMcpRegistryManifest,
  buildMcpServerCard,
  MCP_HTTP_METHODS,
  handleMcpGetDiscovery,
  handleMcpPostJsonRpc,
} from "./mcp";
import { IntakePortalDO, PUBLIC_DEMO_WORKSPACE_ID } from "./portalDo";
import { emitOpsTelemetry, reportUnhandledWorkerError, sanitizeTelemetryRoute, shouldSkipTelemetry, trackCheckout } from "./telemetry";
import { DEMO_TEMPLATES } from "./templates";
import type { CheckFinding, PlanTier } from "./types";
import {
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  CLEARINTAKE_INDEXNOW_KEY,
} from "./ui/marketplace";
import {
  renderClientPortalPage,
  renderDemoVideoPage,
  renderHowToUsePage,
  renderInvalidPortalPage,
  renderMondayPricingPage,
  renderPricingPage,
  renderPrivacyPage,
  renderStudioPage,
  renderSupportPage,
  renderTermsPage,
} from "./ui/pages";
import { APP_CSS } from "./ui/styles";
import { CLEARINTAKE_ICON_PATH, CLEARINTAKE_ICON_SVG } from "./ui/icon";

export { IntakePortalDO, IntakeAdvisorAgent };

const MAX_BODY_BYTES = 524_288; // 512 KiB hard stream guard
const MAX_MULTIPART_BYTES = 655_360; // 640 KiB total multipart allowance (512 KiB file + headers)

const ALLOWED_ORIGINS = new Set([
  "https://clearintake.pistacks.com",
  "https://clearintake.preps.in",
]);

function isAllowedBrowserOrigin(origin: string | null, requestUrl: URL): boolean {
  if (!origin) return true;
  if (origin === requestUrl.origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  const isLocalHost = requestUrl.hostname === "localhost" || requestUrl.hostname === "127.0.0.1";
  if (isLocalHost && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin)) return true;
  return false;
}

function extractReviewerSessionToken(request: Request): string | null {
  const headerToken = request.headers.get("x-reviewer-token")?.trim();
  if (headerToken) return headerToken;
  const auth = request.headers.get("authorization")?.trim();
  if (auth && /^Bearer\s+rvs1\./i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, "").trim();
  }
  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === "clearintake_ws_session") {
      const val = rest.join("=").trim();
      if (val) return decodeURIComponent(val);
    }
  }
  return null;
}

function buildSessionCookieHeader(sessionToken: string, requestUrl: URL): string {
  const secure = requestUrl.protocol === "https:" ? "; Secure" : "";
  return `clearintake_ws_session=${encodeURIComponent(sessionToken)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${secure}`;
}

async function resolveWorkspaceReviewerSession(
  env: Env,
  workspaceId: string,
  request: Request,
) {
  const token = extractReviewerSessionToken(request);
  if (!token) return null;
  const stub = getWorkspaceStub(env, workspaceId);
  return stub.verifyWorkspaceReviewerSession(workspaceId, token);
}

class PayloadTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Request payload exceeds maximum allowed size of ${limitBytes} bytes.`);
  }
}

async function readBoundedBytes(request: Request, maxBytes: number) {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Payload too large");
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readBoundedBodyText(request: Request, maxBytes = MAX_BODY_BYTES) {
  return new TextDecoder().decode(await readBoundedBytes(request, maxBytes));
}

async function readBoundedJson(request: Request, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const raw = await readBoundedBodyText(request, maxBytes);
  if (!raw.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected a JSON object body.");
  }
  return parsed as Record<string, unknown>;
}

function sanitizeWorkspaceId(raw: unknown): string {
  if (typeof raw !== "string") return "ws-clearintake-demo";
  const cleaned = raw.trim();
  if (!/^[A-Za-z0-9._:-]{3,80}$/.test(cleaned)) {
    throw new Error(
      "Workspace identifier must be 3–80 characters containing only letters, digits, dots, colons, underscores, or hyphens.",
    );
  }
  return cleaned;
}

function getWorkspaceStub(env: Env, workspaceId: string): DurableObjectStub<IntakePortalDO> {
  return env.INTAKE_PORTAL_DO.getByName(workspaceId);
}

function checkoutHref(env: Env) {
  const url = resolveCheckoutConfig(env as ConversionBindings).checkout.pro;
  return url?.startsWith("https://buy.polar.sh/") ? "/checkout/pro" : url;
}

const MCP_CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": MCP_HTTP_METHODS.join(", "),
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-API-Key, X-Workspace-Id, Mcp-Session-Id",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(MCP_CORS_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (!headers.has("X-Content-Type-Options")) {
    headers.set("X-Content-Type-Options", "nosniff");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function htmlResponse(request: Request, html: string, status = 200): Response {
  const reqUrl = new URL(request.url);
  const wsProto = reqUrl.protocol === "https:" ? "wss:" : "ws:";
  const wsOrigin = `${wsProto}//${reqUrl.host}`;
  // The shared beacon sends location.pathname and document.referrer verbatim.
  const portal = reqUrl.pathname.startsWith("/p/");
  if (!portal && !shouldSkipTelemetry(request)) {
    html = html.replace("</body>", '<script defer src="https://ops.pistacks.com/beacon.js?v=1.0.1" data-app="clearintake-monday"></script></body>');
  }
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        `frame-ancestors 'self' https://*.monday.com https://monday.com; script-src 'self' 'unsafe-inline' https://ops.pistacks.com https://*.monday.com; connect-src 'self' ${wsOrigin} https://ops.pistacks.com https://api.monday.com https://*.monday.com;`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": portal ? "no-referrer" : "strict-origin-when-cross-origin",
    },
  });
}

// Ops stores message as friction detail. Never forward summaries or document text.
export function verificationDetail(check: CheckFinding): string {
  const hint = check.repairHint;
  if (check.check !== "month_coverage" || !hint) return "Document verification failed.";
  const months = (values: string[] = []) =>
    values.filter(m => typeof m === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(m));
  const detected = months(hint.detectedMonths);
  const missing = months(hint.missingMonths);
  const required = [...months(hint.coveredRequired), ...missing].sort();
  const list = (values: string[]) => values.length > 12 ? String(values.length) : values.join(",") || "none";
  return 'Detected ' + list(detected) + ' / required ' + list(required) + ' / missing ' + list(missing);
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function isExpectedClientError(err: unknown): boolean {
  if (err instanceof PayloadTooLargeError || err instanceof SyntaxError) {
    return true;
  }
  if (
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof RangeError ||
    err instanceof URIError
  ) {
    return false;
  }
  if (!(err instanceof Error)) {
    return false;
  }
  return /invalid|expired|revoked|Cannot finalize yet|Expected a JSON object body|Workspace identifier must be|was not found in workspace|does not exist on this checklist|Provide a specific exception explanation|Enter a question or exception explanation/i.test(
    err.message,
  );
}

async function applyProviderBilling(request: Request, env: Env, ctx: ExecutionContext, payload: Record<string, unknown>) {
  const billingProvider = payload.provider;
  if ((billingProvider !== "monday_mor" && billingProvider !== "dodo") ||
      typeof payload.workspaceId !== "string" || typeof payload.status !== "string" ||
      !["active", "paid", "canceled", "revoked"].includes(payload.status)) {
    return new Response(null, { status: 400 });
  }
  const workspaceId = sanitizeWorkspaceId(payload.workspaceId);
  const active = payload.status === "active" || payload.status === "paid";
  const subscriptionId = payload.subscriptionId;
  const planTier: PlanTier = !active ? "free" : billingProvider === "dodo" ? "pro_dodo" : "pro_monday_mor";

  const stub = getWorkspaceStub(env, workspaceId);
  const entitlement = await stub.updateWorkspaceEntitlement({
    workspaceId,
    planTier,
    billingProvider: active ? billingProvider : "none",
    billingSubscriptionId:
      typeof subscriptionId === "string" ? subscriptionId : null,
  });
  if (active && planTier !== "free") {
    emitOpsTelemetry(request, ctx, {
      kind: "funnel",
      route: "/api/v1/webhooks/billing",
      stage: "checkout_paid",
      context: `${billingProvider}:${planTier}`,
      isBot: false,
    });
  }
  return jsonResponse({ ok: true, entitlement });
}

const routes = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      const { pathname } = url;
      const method = request.method === "HEAD" ? "GET" : request.method.toUpperCase();

      const { OPS_EVAL_INGEST_TOKEN: evalToken } = env as Env & { OPS_EVAL_INGEST_TOKEN?: string };
      if (pathname === "/api/price-feedback") {
        if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
        const origin = request.headers.get("origin");
        if (origin && origin !== url.origin) return new Response(null, { status: 403 });
        try {
          const limit = 8192;
          if (Number(request.headers.get("content-length")) > limit) return new Response(null, { status: 413 });
          const data = await readBoundedJson(request, limit);
          if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) {
            return new Response(null, { status: 400 });
          }
          return forwardFeedback(data, evalToken);
        } catch (err) {
          return new Response(null, { status: err instanceof PayloadTooLargeError ? 413 : 400 });
        }
      }

      const historicalBilling = pathname === "/api/v1/webhooks/billing";
      if (pathname === "/api/webhooks/polar" || historicalBilling) {
        if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
        const limit = 256 * 1024;
        if (Number(request.headers.get("content-length")) > limit) return new Response(null, { status: 413 });
        try {
          const bytes = await readBoundedBytes(request, limit);
          if (historicalBilling) {
            const secret = (env as Env & { BILLING_WEBHOOK_SECRET?: string }).BILLING_WEBHOOK_SECRET;
            const raw = new TextDecoder().decode(bytes);
            if (secret && await verifyBillingWebhook(secret, request.headers, raw)) {
              const payload = JSON.parse(raw);
              if (payload?.provider === "monday_mor" || payload?.provider === "dodo") {
                return await applyProviderBilling(request, env, ctx, payload);
              }
              // Preserve Standard deliveries to the old endpoint during secret migration.
              const polarSecret = (env as Env & { POLAR_WEBHOOK_SECRET?: string }).POLAR_WEBHOOK_SECRET;
              if (!polarSecret) return await receivePolar({ ...env, POLAR_WEBHOOK_SECRET: secret }, request, bytes);
            }
          }
          return await receivePolar(env, request, bytes);
        } catch (err) {
          // Neither signed payloads nor provider/storage exceptions belong in telemetry.
          return new Response(null, { status: err instanceof PayloadTooLargeError ? 413 : 503 });
        }
      }

      if (method === "GET" && /^\/(?:api\/)?checkout\/(?:pro|firm-pro|polar)\/?$/.test(pathname)) {
        const checkout = resolvePublicPolarCheckoutUrl(env as ConversionBindings);
        const response = checkout && new URL(checkout).hostname === "buy.polar.sh"
          ? new Response(null, { status: 307, headers: { Location: checkout } })
          : htmlResponse(request, renderPricingPage({ polarCheckoutUrl: null }));
        response.headers.set("Cache-Control", "no-store");
        trackCheckout(request, ctx, response);
        return response;
      }

      if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
      }

      // 0a. Authenticated Streaming Advisor Agent Route (/agents/intake-advisor/:roomId/*)
      // Restrict external routing strictly to { INTAKE_ADVISOR } and verify signed ticket + Origin before connect/request.
      if (pathname.startsWith("/agents/")) {
        const roomMatch = /^\/agents\/intake-advisor\/([a-z]+_[0-9a-f]{24})(?:\/|$)/.exec(pathname);
        if (!roomMatch) {
          return jsonResponse({ ok: false, error: "Invalid advisor room route." }, 404);
        }
        const expectedRoomId = roomMatch[1]!;
        const ticketSecret = getAdvisorTicketSecret(env, url.hostname);
        if (!ticketSecret) {
          return jsonResponse({ ok: false, error: "Advisor signing secret is not configured." }, 503);
        }

        const authorizeAdvisorRequest = async (req: Request): Promise<Response | undefined> => {
          const reqUrl = new URL(req.url);
          if (!isAllowedBrowserOrigin(req.headers.get("origin"), reqUrl)) {
            return jsonResponse({ ok: false, error: "Origin not permitted for advisor connection." }, 403);
          }
          const ticket =
            reqUrl.searchParams.get("ticket") ||
            req.headers.get("x-advisor-ticket") ||
            "";
          const verified = await verifyAdvisorTicket(ticket, ticketSecret);
          if (!verified || verified.roomId !== expectedRoomId) {
            return jsonResponse({ ok: false, error: "Advisor session ticket is missing, invalid, or expired." }, 401);
          }
          return undefined;
        };

        const agentResponse = await routeAgentRequest(
          request,
          { INTAKE_ADVISOR: env.INTAKE_ADVISOR },
          {
            onBeforeRequest: authorizeAdvisorRequest,
            onBeforeConnect: authorizeAdvisorRequest,
          },
        );
        if (agentResponse) return agentResponse;
        return jsonResponse({ ok: false, error: "Advisor agent unavailable." }, 404);
      }

      console.log(
        JSON.stringify({
          message: "incoming_request",
          method: request.method,
          path: sanitizeTelemetryRoute(pathname),
        }),
      );

      try {
        // 0. Streamable HTTP MCP Server (/mcp) & Discovery (/.well-known/mcp.json, /icon.svg, IndexNow)
        if (method === "GET" && (pathname === CLEARINTAKE_ICON_PATH || pathname === "/favicon.svg")) {
          return withCors(
            new Response(CLEARINTAKE_ICON_SVG, {
              status: 200,
              headers: {
                "Content-Type": "image/svg+xml; charset=utf-8",
                "Cache-Control": "public, max-age=86400",
                "X-Content-Type-Options": "nosniff",
              },
            }),
          );
        }
        if (
          method === "GET" &&
          pathname === "/.well-known/mcp/server-card.json"
        ) {
          return withCors(
            jsonResponse(buildMcpServerCard(), 200, {
              "Cache-Control": "public, max-age=300",
            }),
          );
        }
        if (
          method === "GET" &&
          (pathname === "/.well-known/mcp.json" || pathname === "/mcp.json")
        ) {
          return withCors(Response.json(buildMcpRegistryManifest()));
        }
        if (pathname === "/mcp") {
          if (method === "GET") {
            return withCors(handleMcpGetDiscovery());
          }
          if (method === "POST") {
            return withCors(
              await handleMcpPostJsonRpc(request, ctx, evalToken),
            );
          }
        }
        if (method === "GET" && pathname === `/${CLEARINTAKE_INDEXNOW_KEY}.txt`) {
          return new Response(CLEARINTAKE_INDEXNOW_KEY, {
            status: 200,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "public, max-age=3600",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      // 1. Bundled UI Styles, Client Scripts & Manifest
      if (method === "GET" && pathname === "/assets/styles.css") {
        return new Response(APP_CSS, {
          status: 200,
          headers: {
            "Content-Type": "text/css; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        });
      }
      if (method === "GET" && pathname === "/assets/studio.js") {
        return new Response(STUDIO_CLIENT_JS, {
          status: 200,
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        });
      }
      if (method === "GET" && pathname === "/assets/portal.js") {
        return new Response(PORTAL_CLIENT_JS, {
          status: 200,
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        });
      }
      if (method === "GET" && pathname === "/assets/chat-island.js") {
        return new Response(CHAT_ISLAND_JS, {
          status: 200,
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        });
      }
      if (method === "GET" && pathname === "/monday-app-manifest.json") {
        return jsonResponse(mondayManifest, 200);
      }
      if (method === "GET" && (pathname === "/api/v1/health" || pathname === "/health")) {
        return jsonResponse({
          ok: true,
          service: "clearintake-monday",
          appName: env.APP_NAME,
          durableObject: "IntakePortalDO",
          aiModel: env.WORKERS_AI_MODEL,
        });
      }
      if (method === "GET" && pathname === "/api/v1/config") {
        return handleConfigGet(env as ConversionBindings);
      }
      if (pathname === "/api/v1/intent") {
        return await handleIntentPost(request, env as ConversionBindings, ctx);
      }
      if (pathname === "/api/v1/lead") {
        return await handleLeadPost(request, env as ConversionBindings, ctx);
      }

      if (method === "GET" && pathname === "/api/v1/board") {
        return Response.redirect(new URL("/board-view", url).href, 307);
      }

      // 2. Surface 1 & Marketplace Compliance Pages
      if (method === "GET" && (pathname === "/" || pathname === "/board-view" || pathname === "/monday-view")) {
        if (pathname === "/") {
          const checkoutSuccess = url.searchParams.get("checkout") === "success";
          return htmlResponse(request,
            renderStudioPage("/", {
              polarCheckoutUrl: checkoutHref(env),
              checkoutSuccess,
            }),
          );
        }
        return htmlResponse(request, renderStudioPage(pathname));
      }
      if (method === "GET" && pathname === "/monday-pricing") {
        return htmlResponse(request, renderMondayPricingPage());
      }
      if (method === "GET" && pathname === "/pricing") {
        return htmlResponse(request, renderPricingPage({ polarCheckoutUrl: checkoutHref(env) }));
      }
      if (method === "GET" && pathname === "/demo-video") {
        return htmlResponse(request, renderDemoVideoPage());
      }
      if (method === "GET" && pathname === "/how-to-use") {
        return htmlResponse(request, renderHowToUsePage());
      }
      if (method === "GET" && pathname === "/privacy") {
        return htmlResponse(request, renderPrivacyPage());
      }
      if (method === "GET" && pathname === "/terms") {
        return htmlResponse(request, renderTermsPage());
      }
      if (method === "GET" && pathname === "/support") {
        return htmlResponse(request, renderSupportPage());
      }
      if (method === "GET" && pathname === "/robots.txt") {
        return new Response(buildRobotsTxt(), {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (method === "GET" && pathname === "/sitemap.xml") {
        return new Response(buildSitemapXml(), {
          status: 200,
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (method === "GET" && pathname === "/llms.txt") {
        return new Response(buildLlmsTxt(), {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      // 3. Surface 2 — External Client Conversational AI Intake Portal (/p/:portalToken)
      if (method === "GET" && pathname.startsWith("/p/")) {
        const token = decodeURIComponent(pathname.slice(3));
        const routed = parsePortalTokenRouting(token);
        if (!routed) {
          return htmlResponse(request, renderInvalidPortalPage(), 404);
        }
        const stub = getWorkspaceStub(env, routed.workspaceId);
        const portal = await stub.getPortalByToken(token);
        if (!portal) {
          return htmlResponse(request, renderInvalidPortalPage(), 404);
        }
        const reviewerSession = await resolveWorkspaceReviewerSession(env, routed.workspaceId, request);
        const projectedPortal = projectPortalSnapshot(portal, reviewerSession ? "reviewer" : "client");
        if (request.method === "GET" && request.headers.get("sec-fetch-mode") === "navigate" &&
            request.headers.get("sec-fetch-dest") === "document" && !excludedRunRequest(request)) {
          emitOpsTelemetry(request, ctx, { kind: "funnel", stage: "pageview", route: "/p/:portalToken" });
        }
        return htmlResponse(request,
          renderClientPortalPage(projectedPortal, {
            polarCheckoutUrl: checkoutHref(env),
            isReviewer: Boolean(reviewerSession),
          }),
        );
      }

      // 3b. Workspace Reviewer Session & Advisor Ticket Issuance
      if (method === "POST" && pathname === "/api/v1/session/standalone") {
        const body = await readBoundedJson(request);
        const workspaceId = sanitizeWorkspaceId(body.workspaceId);
        const actor = typeof body.actor === "string" ? body.actor.trim().slice(0, 80) : undefined;
        const stub = getWorkspaceStub(env, workspaceId);
        const claimed = await stub.claimStandaloneWorkspace({ workspaceId, actor });
        if (!claimed.ok) {
          return jsonResponse({ ok: false, error: claimed.error }, 403);
        }
        return jsonResponse(
          { ok: true, workspaceId, sessionToken: claimed.sessionToken },
          200,
          { "Set-Cookie": buildSessionCookieHeader(claimed.sessionToken, url), "Cache-Control": "no-store" },
        );
      }

      if (method === "POST" && pathname === "/api/v1/session/monday") {
        const body = await readBoundedJson(request);
        const sessionTokenJwt = typeof body.sessionToken === "string" ? body.sessionToken.trim() : "";
        const mondaySecret = (env as Env & { MONDAY_SIGNING_SECRET?: string }).MONDAY_SIGNING_SECRET ?? "";
        const verified = await verifyMondaySessionJwt(sessionTokenJwt, mondaySecret);
        if (!verified) {
          return jsonResponse({ ok: false, error: "Invalid or expired monday.com session token." }, 401);
        }
        const workspaceId = `monday-${verified.accountId}`;
        const stub = getWorkspaceStub(env, workspaceId);
        const issued = await stub.issueMondayReviewerSession({
          workspaceId,
          actor: `monday-user-${verified.userId}`,
        });
        return jsonResponse(
          { ok: true, workspaceId, sessionToken: issued.sessionToken },
          200,
          { "Set-Cookie": buildSessionCookieHeader(issued.sessionToken, url), "Cache-Control": "no-store" },
        );
      }

      if (method === "POST" && pathname === "/api/v1/advisor/session") {
        const body = await readBoundedJson(request);
        const mode = body.mode === "portal" ? "portal" : "studio";
        const secret = getAdvisorTicketSecret(env, url.hostname);
        if (!secret) {
          return jsonResponse({ ok: false, error: "Advisor signing secret is not configured." }, 503);
        }

        if (mode === "portal") {
          const token = typeof body.portalToken === "string" ? body.portalToken.trim() : "";
          const routed = parsePortalTokenRouting(token);
          if (!routed) {
            return jsonResponse({ ok: false, error: "Invalid portal token." }, 401);
          }
          const stub = getWorkspaceStub(env, routed.workspaceId);
          const portal = await stub.getPortalByToken(token);
          if (!portal) {
            return jsonResponse({ ok: false, error: "Portal link is expired, revoked, or invalid." }, 404);
          }
          const reviewerSession = await resolveWorkspaceReviewerSession(env, routed.workspaceId, request);
          const audience = reviewerSession ? "reviewer" : "client";
          const roomId = await deriveAdvisorRoomId({
            workspaceId: portal.workspaceId,
            scopeId: portal.portalId,
            audience,
            secretMaterial: secret,
          });
          const advisorTicket = await signAdvisorTicket(
            {
              roomId,
              workspaceId: portal.workspaceId,
              portalId: portal.portalId,
              audience,
              actor: reviewerSession ? reviewerSession.actor : portal.clientName,
              exp: Date.now() + 15 * 60_000,
            },
            secret,
          );
          return jsonResponse(
            { ok: true, roomId, advisorTicket, audience, portalRevision: portal.revision },
            200,
            { "Cache-Control": "no-store" },
          );
        }

        const requestedWs = typeof body.workspaceId === "string" && body.workspaceId.trim()
          ? sanitizeWorkspaceId(body.workspaceId)
          : PUBLIC_DEMO_WORKSPACE_ID;
        const reviewerSession =
          requestedWs !== PUBLIC_DEMO_WORKSPACE_ID
            ? await resolveWorkspaceReviewerSession(env, requestedWs, request)
            : null;
        const audience = reviewerSession ? "reviewer" : "demo";
        const effectiveWs = reviewerSession ? requestedWs : PUBLIC_DEMO_WORKSPACE_ID;
        // P1-23: Isolate each public Studio visitor into an ephemeral room so visitors never share transcripts!
        const roomId = reviewerSession
          ? await deriveAdvisorRoomId({
              workspaceId: effectiveWs,
              scopeId: "studio",
              audience: "reviewer",
              secretMaterial: secret,
            })
          : `demo_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
        const advisorTicket = await signAdvisorTicket(
          {
            roomId,
            workspaceId: effectiveWs,
            portalId: null,
            audience,
            actor: reviewerSession ? reviewerSession.actor : "Studio Visitor",
            exp: Date.now() + 15 * 60_000,
          },
          secret,
        );
        return jsonResponse(
          { ok: true, roomId, advisorTicket, audience },
          200,
          { "Cache-Control": "no-store" },
        );
      }

      // 4. Demo Templates & Workspace Overview APIs
      if (method === "GET" && pathname === "/api/v1/demo-templates") {
        return jsonResponse({ ok: true, templates: DEMO_TEMPLATES });
      }

      const wsOverviewMatch = /^\/api\/v1\/workspace\/([^/]+)\/overview$/.exec(pathname);
      if (method === "GET" && wsOverviewMatch) {
        const workspaceId = sanitizeWorkspaceId(decodeURIComponent(wsOverviewMatch[1]!));
        const reviewerSession = await resolveWorkspaceReviewerSession(env, workspaceId, request);
        const stub = getWorkspaceStub(env, workspaceId);
        const overview = await stub.getWorkspaceOverview(workspaceId, Boolean(reviewerSession));
        return jsonResponse({ ok: true, ...overview,
          entitlement: { ...overview.entitlement, billingSubscriptionId: null, webhookUrl: null },
        });
      }

      const wsCapMatch = /^\/api\/v1\/workspace\/([^/]+)\/token-cap$/.exec(pathname);
      if (method === "POST" && wsCapMatch) {
        const workspaceId = sanitizeWorkspaceId(decodeURIComponent(wsCapMatch[1]!));
        if (workspaceId !== PUBLIC_DEMO_WORKSPACE_ID) {
          const session = await resolveWorkspaceReviewerSession(env, workspaceId, request);
          if (!session) {
            return jsonResponse({ ok: false, error: "Workspace reviewer session required to modify token cap." }, 403);
          }
        }
        const body = await readBoundedJson(request);
        const monthlyTokenCap =
          typeof body.monthlyTokenCap === "number" ? body.monthlyTokenCap : Number(body.monthlyTokenCap);
        if (!Number.isFinite(monthlyTokenCap) || monthlyTokenCap < 0) {
          return jsonResponse({ ok: false, error: "Provide a valid non-negative monthlyTokenCap number." }, 400);
        }
        const stub = getWorkspaceStub(env, workspaceId);
        const tokenBudget = await stub.setMonthlyTokenCap({
          workspaceId,
          monthlyTokenCap,
        });
        return jsonResponse({ ok: true, tokenBudget });
      }

      // 5. Plain-English Checklist -> Deterministic Verification Spec Compiler
      if (method === "POST" && pathname === "/api/v1/compile-template") {
        const body = await readBoundedJson(request);
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (prompt.length < 10) {
          return jsonResponse(
            {
              ok: false,
              error:
                "Checklist description is too brief — write at least 10 characters describing required documents, date coverage, or Tax IDs.",
            },
            400,
          );
        }
        const workspaceId = sanitizeWorkspaceId(body.workspaceId);
        const name = typeof body.name === "string" ? body.name.trim() : undefined;
        const save = body.save !== false;
        const forceDeterministic = body.forceDeterministic === true;

        const stub = getWorkspaceStub(env, workspaceId);
        let newSessionCookie: string | null = null;
        if (workspaceId !== PUBLIC_DEMO_WORKSPACE_ID) {
          const existingSession = await resolveWorkspaceReviewerSession(env, workspaceId, request);
          if (!existingSession) {
            const existsInfo = await stub.workspaceExists(workspaceId);
            if (existsInfo.exists || /^monday-/i.test(workspaceId)) {
              return jsonResponse({ ok: false, error: "Workspace reviewer session required to compile templates for this workspace." }, 403);
            }
            const claimed = await stub.claimStandaloneWorkspace({ workspaceId });
            if (!claimed.ok) return jsonResponse({ ok: false, error: claimed.error }, 403);
            newSessionCookie = buildSessionCookieHeader(claimed.sessionToken, url);
          }
        }

        const result = await stub.compileAndSaveTemplate({
          workspaceId,
          prompt,
          name,
          save,
          forceDeterministic,
        });
        const ownInput = !excludedRunRequest(request) && !markedTraffic(body) && !seeded(workspaceId, prompt);
        if (evalToken && ownInput) capture(ctx, request, evalToken, {
          action: "compile", itemCount: result.template.slots.length,
        });
        emitOpsTelemetry(request, ctx, {
          kind: "funnel",
          route: "/api/v1/compile-template",
          stage: ownInput ? "real_run" : "sample_run",
          context: `slots:${result.template.slots.length}`,
        });
        return jsonResponse(
          { ok: true, ...result },
          200,
          newSessionCookie ? { "Set-Cookie": newSessionCookie } : undefined,
        );
      }

      // 6. Create Signed External Client Portal Link
      if (method === "POST" && pathname === "/api/v1/portals") {
        const body = await readBoundedJson(request);
        const workspaceId = sanitizeWorkspaceId(body.workspaceId);
        const templateId =
          typeof body.templateId === "string" && body.templateId.trim()
            ? body.templateId.trim()
            : "tpl_demo_accounting_tax_bank";
        const clientEntityName =
          typeof body.clientEntityName === "string" ? body.clientEntityName.trim() : "";
        const clientName =
          typeof body.clientName === "string" && body.clientName.trim()
            ? body.clientName.trim()
            : clientEntityName;

        if (clientEntityName.length < 2) {
          return jsonResponse(
            {
              ok: false,
              error:
                "Provide clientEntityName (at least 2 characters) so ClearIntake can verify entity name consistency across uploads.",
            },
            400,
          );
        }

        const stub = getWorkspaceStub(env, workspaceId);
        let newSessionCookie: string | null = null;
        let issuedSessionToken: string | undefined;
        if (workspaceId !== PUBLIC_DEMO_WORKSPACE_ID) {
          const existingSession = await resolveWorkspaceReviewerSession(env, workspaceId, request);
          if (!existingSession) {
            const existsInfo = await stub.workspaceExists(workspaceId);
            if (existsInfo.exists || /^monday-/i.test(workspaceId)) {
              return jsonResponse({ ok: false, error: "Workspace reviewer session required to issue portals in this workspace." }, 403);
            }
            const claimed = await stub.claimStandaloneWorkspace({ workspaceId });
            if (!claimed.ok) return jsonResponse({ ok: false, error: claimed.error }, 403);
            issuedSessionToken = claimed.sessionToken;
            newSessionCookie = buildSessionCookieHeader(claimed.sessionToken, url);
          }
        }

        const portal = await stub.createPortal({
          workspaceId,
          templateId,
          clientName,
          clientEmail: typeof body.clientEmail === "string" ? body.clientEmail : undefined,
          clientEntityName,
          mondayBoardId: typeof body.mondayBoardId === "string" ? body.mondayBoardId : undefined,
          mondayItemId: typeof body.mondayItemId === "string" ? body.mondayItemId : undefined,
          expiresInDays: typeof body.expiresInDays === "number" ? body.expiresInDays : undefined,
        });
        if (evalToken && !markedTraffic(body) && !samplePortal(portal)) capture(ctx, request, evalToken, {
          action: "create", itemCount: portal.slots.length,
        });
        return jsonResponse(
          { ok: true, portal, ...(issuedSessionToken ? { reviewerSessionToken: issuedSessionToken } : {}) },
          201,
          newSessionCookie ? { "Set-Cookie": newSessionCookie } : undefined,
        );
      }

      // 7. Polar.sh / Dodo / monday.com MoR Entitlements & Billing Webhook
      if (method === "POST" && (pathname === "/api/v1/entitlements" || pathname === "/api/v1/entitlements/lookup")) {
        const bytes = await readBoundedBytes(request, MAX_BODY_BYTES);
        const secret = (env as Env & { BILLING_WEBHOOK_SECRET?: string }).BILLING_WEBHOOK_SECRET;
        if (!secret || !await verifyStandardWebhook(secret, request.headers, bytes)) {
          return new Response(null, { status: 401 });
        }
        const body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
        // Bind signed requests to their operation. A lookup cannot be replayed as a write.
        if (pathname.endsWith("/lookup")) {
          if (body?.action !== "lookup" || typeof body.receipt !== "string" ||
              !/^(order|subscription):[a-zA-Z0-9_-]{1,128}$/.test(body.receipt)) {
            return new Response(null, { status: 400 });
          }
          const receipt = await env.POLAR_LEDGER.getByName("clearintake").lookup(body.receipt);
          return Response.json({ active: false, ...receipt }, { headers: { "Cache-Control": "no-store" } });
        }
        if (!body || body.action !== undefined || typeof body.workspaceId !== "string" || typeof body.planTier !== "string") {
          return new Response(null, { status: 400 });
        }
        const workspaceId = sanitizeWorkspaceId(body.workspaceId);
        const validTiers = new Set<PlanTier>(["free", "pro_monday_mor", "pro_polar", "pro_dodo"]);
        if (!validTiers.has(body.planTier as PlanTier)) return new Response(null, { status: 400 });
        const planTier = body.planTier as PlanTier;
        const rawProvider = typeof body.billingProvider === "string" ? body.billingProvider : "none";
        const billingProvider =
          rawProvider === "monday_mor" || rawProvider === "polar" || rawProvider === "dodo"
            ? rawProvider
            : "none";

        const stub = getWorkspaceStub(env, workspaceId);
        const entitlement = await stub.updateWorkspaceEntitlement({
          workspaceId,
          planTier,
          billingProvider,
          billingSubscriptionId:
            typeof body.billingSubscriptionId === "string" ? body.billingSubscriptionId : undefined,
          monthlyTokenCap: typeof body.monthlyTokenCap === "number" ? body.monthlyTokenCap : undefined,
          webhookUrl: typeof body.webhookUrl === "string" ? body.webhookUrl : undefined,
          mondayBoardId: typeof body.mondayBoardId === "string" ? body.mondayBoardId : undefined,
        });
        if (planTier !== "free") {
          emitOpsTelemetry(request, ctx, {
            kind: "funnel",
            route: "/api/v1/entitlements",
            stage: "checkout_paid",
            context: `${billingProvider}:${planTier}`,
            isBot: false,
          });
        }
        return jsonResponse({ ok: true, entitlement });
      }

      if (method === "POST" && pathname === "/api/v1/billing/activate-license") {
        const body = await readBoundedJson(request);
        const workspaceId = sanitizeWorkspaceId(body.workspaceId);
        if (/^(monday-|ws-clearintake-demo$|ws-default$)/i.test(workspaceId)) {
          return jsonResponse({ ok: false, error: "Enter your own standalone workspace identifier first." }, 400);
        }
        const key = typeof body.licenseKey === "string" ? body.licenseKey.trim() : "";
        if (!/^CINT-\S{1,250}$/.test(key)) {
          return jsonResponse({ ok: false, error: "Enter a license key starting with CINT-." }, 400);
        }
        const validation = await validatePolarLicense(key);
        if (validation === "unavailable") {
          return jsonResponse({ ok: false, error: "Polar validation is unavailable. Try again later." }, 503);
        }
        if (validation === "invalid") {
          return jsonResponse({ ok: false, error: "This license is invalid or no longer active." }, 400);
        }
        const entitlement = await env.POLAR_LEDGER.getByName("clearintake")
          .activate(validation.customer, workspaceId, validation.expires);
        if (!entitlement) return jsonResponse({ ok: false, error: "License unavailable for this workspace." }, 400);
        return jsonResponse({ ok: true, entitlement });
      }

      // 8. External Client Portal Interactive APIs (/api/v1/portal/:token/*)
      const portalApiMatch = /^\/api\/v1\/portal\/([^/]+)(?:\/(upload|chat|exception|finalize|packet|apply-proposal|sync-retry|export\/(?:xlsx|csv|followup|audit-html)))?$/.exec(
        pathname,
      );
      if (portalApiMatch) {
        const token = decodeURIComponent(portalApiMatch[1]!);
        const action = portalApiMatch[2] ?? "inspect";
        const routed = parsePortalTokenRouting(token);
        if (!routed) {
          return jsonResponse(
            { ok: false, error: "Client portal token format or cryptographic signature is invalid." },
            404,
          );
        }
        const stub = getWorkspaceStub(env, routed.workspaceId);
        const reviewerSession = await resolveWorkspaceReviewerSession(env, routed.workspaceId, request);
        const callerRole: "client" | "reviewer" = reviewerSession ? "reviewer" : "client";

        if (method === "GET" && action === "inspect") {
          const portal = await stub.getPortalByToken(token);
          if (!portal) {
            return jsonResponse({ ok: false, error: "Client portal link is expired, revoked, or invalid." }, 404);
          }
          return jsonResponse({ ok: true, portal: projectPortalSnapshot(portal, callerRole) });
        }

        if (method === "GET" && action === "packet") {
          const portal = await stub.getPortalByToken(token);
          if (!portal) {
            return jsonResponse({ ok: false, error: "Client portal link is expired, revoked, or invalid." }, 404);
          }
          const projected = projectPortalSnapshot(portal, callerRole);
          if (!projected.packet) {
            return jsonResponse(
              {
                ok: false,
                error: "Structured packet has not been finalized yet — verify or log reviewer-approved waivers for all required slots first.",
              },
              409,
            );
          }
          return jsonResponse(projected.packet, 200, {
            "Content-Disposition": `attachment; filename="${projected.packet.packetId}.json"`,
            "Cache-Control": "private, no-store",
          });
        }

        if (method === "GET" && action.startsWith("export/")) {
          const portal = await stub.getPortalByToken(token);
          if (!portal) {
            return jsonResponse({ ok: false, error: "Client portal link is expired, revoked, or invalid." }, 404);
          }
          const format = action.slice(7);
          const safeSlug = portal.clientEntityName.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "client";
          if (format === "xlsx") {
            const bytes = buildReadinessTrackerXlsx(portal, callerRole);
            return new Response(bytes as BodyInit, {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Content-Disposition": `attachment; filename="${safeSlug}_intake_tracker.xlsx"`,
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Cache-Control": "private, no-store",
              },
            });
          }
          if (format === "csv") {
            const csvText = buildMondayImportCsv(portal, callerRole);
            return new Response(csvText, {
              status: 200,
              headers: {
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": `attachment; filename="${safeSlug}_monday_import.csv"`,
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Cache-Control": "private, no-store",
              },
            });
          }
          if (format === "followup") {
            const emailText = buildClientFollowUpEmail(portal, url.origin, callerRole);
            return new Response(emailText, {
              status: 200,
              headers: {
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Disposition": `attachment; filename="${safeSlug}_followup_email.txt"`,
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Cache-Control": "private, no-store",
              },
            });
          }
          if (format === "audit-html") {
            const auditHtml = buildComplianceAuditHtml(portal, callerRole);
            return buildAuditHtmlResponse(auditHtml, `${safeSlug}_compliance_audit.html`);
          }
        }

        if (method === "POST" && action === "upload") {
          // Authenticate portal BEFORE expensive multipart/ZIP/PDF parsing
          const existingPortal = await stub.getPortalByToken(token);
          if (!existingPortal) {
            return jsonResponse({ ok: false, error: "Client portal link is expired, revoked, or invalid." }, 404);
          }

          let slotId = "";
          let filename = "document.txt";
          let contentText = "";
          let csvUpload = false;
          let fileSha256: string | undefined;
          let hashBasis: "original_bytes" | "extracted_text" | "pasted_text" = "pasted_text";
          let pageCountVerified: number | null | undefined;
          let forceDeterministic = false;
          let marked = false;
          let idempotencyKey: string | undefined;

          const ct = request.headers.get("content-type") || "";
          if (ct.includes("multipart/form-data")) {
            // Bound total multipart payload BEFORE calling formData()
            const rawMultipart = await readBoundedBytes(request, MAX_MULTIPART_BYTES);
            const boundedReq = new Request(request.url, {
              method: "POST",
              headers: { "Content-Type": ct },
              body: rawMultipart,
            });
            const form = await boundedReq.formData();
            marked = markedTraffic(Object.fromEntries(form));
            slotId = String(form.get("slotId") ?? "").trim();
            const rawIdem = form.get("idempotencyKey");
            if (typeof rawIdem === "string" && rawIdem.trim()) idempotencyKey = rawIdem.trim().slice(0, 128);
            const fileField = form.get("file");
            if (fileField instanceof File) {
              if (fileField.size > MAX_BODY_BYTES) {
                throw new PayloadTooLargeError(MAX_BODY_BYTES);
              }
              filename = fileField.name || filename;
              const bytes = await fileField.arrayBuffer();
              fileSha256 = await sha256Hex(bytes);
              hashBasis = "original_bytes";
              const isXlsx =
                fileField.type.includes("spreadsheetml") || /\.xlsx$/i.test(filename);
              const isLegacyXls = /\.xls$/i.test(filename) && !isXlsx;
              if (isLegacyXls) {
                return jsonResponse(
                  { ok: false, error: "Legacy .xls files are not supported. Save as .xlsx or CSV with a Date column." },
                  415,
                );
              }
              if (isXlsx) {
                const parsedWb = await parseXlsxWorkbook(bytes);
                if (!parsedWb.ok) {
                  return jsonResponse(
                    {
                      ok: false,
                      error: `${parsedWb.error} Export Excel statements as CSV with a Date column (YYYY-MM-DD), or upload a valid .xlsx workbook.`,
                    },
                    415,
                  );
                }
                csvUpload = parsedWb.isTransactionLedger;
                contentText = parsedWb.normalizedText;
              } else if (/\.csv$/i.test(filename) || fileField.type === "text/csv") {
                csvUpload = true;
                contentText = decodeCsv(bytes);
              } else if (/\.pdf$/i.test(filename) || fileField.type === "application/pdf") {
                const extractedPdf = await extractPdfText(bytes);
                pageCountVerified = extractedPdf.pageCount;
                contentText = extractedPdf.text;
                if (extractedPdf.status === "scanned" || extractedPdf.status === "unsupported") {
                  contentText = extractedPdf.text; // Will fail legibility cleanly with actionable guidance
                }
              } else {
                contentText = new TextDecoder().decode(bytes);
                if (contentText.startsWith("PK\x03\x04")) {
                  const parsedWb = await parseXlsxWorkbook(bytes);
                  if (!parsedWb.ok) {
                    return jsonResponse(
                      { ok: false, error: "Export Excel statements as CSV with a Date column (YYYY-MM-DD), or upload a valid .xlsx workbook." },
                      415,
                    );
                  }
                  csvUpload = parsedWb.isTransactionLedger;
                  contentText = parsedWb.normalizedText;
                }
              }
            } else {
              filename = String(form.get("filename") ?? filename).trim();
              contentText = String(form.get("contentText") ?? "");
              hashBasis = "pasted_text";
            }
          } else {
            const body = await readBoundedJson(request);
            marked = markedTraffic(body);
            slotId = typeof body.slotId === "string" ? body.slotId.trim() : "";
            filename = typeof body.filename === "string" && body.filename.trim() ? body.filename.trim() : filename;
            contentText = typeof body.contentText === "string" ? body.contentText : "";
            forceDeterministic = body.forceDeterministic === true;
            if (typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()) {
              idempotencyKey = body.idempotencyKey.trim().slice(0, 128);
            }
            if (/\.xlsx?$/i.test(filename) || contentText.startsWith("PK\x03\x04")) {
              return jsonResponse(
                { ok: false, error: "Upload .xlsx files directly via file picker (multipart), or export Excel statements as CSV with a Date column." },
                415,
              );
            }
          }

          if (!slotId) {
            return jsonResponse({ ok: false, error: "Specify slotId for the document being verified." }, 400);
          }

          const { ownInput, firstSuccess, ...result } = await stub.uploadDocumentByToken({
            eligibleRun: !excludedRunRequest(request) && !marked && !markedTraffic({ filename }) &&
              (request.headers.get("user-agent") ?? "").trim().length >= 8,
            csvUpload: csvUpload || /\.csv$/i.test(filename),
            token,
            slotId,
            filename,
            contentText,
            fileSha256,
            hashBasis,
            pageCountVerified,
            forceDeterministic,
            idempotencyKey,
            actorRole: callerRole,
            actorName: reviewerSession ? reviewerSession.actor : existingPortal.clientName,
          });
          if (evalToken && ownInput && !samplePortal(result.portal)) capture(ctx, request, evalToken, {
            action: "upload", itemCount: 1, findingCount: result.uploadedDocument.checks.length,
            passed: result.uploadedDocument.verificationStatus === "verified",
          });
          emitOpsTelemetry(request, ctx, {
            kind: "funnel",
            route: "/api/v1/portal/:token/upload",
            stage: ownInput ? "real_run" : "sample_run",
            context: result.uploadedDocument.verificationStatus,
          });
          if (firstSuccess) {
            emitOpsTelemetry(request, ctx, { kind: "funnel", stage: "own_data_success" });
          }

          for (const check of result.uploadedDocument.checks) {
            if (ownInput && !check.passed) {
              emitOpsTelemetry(request, ctx, {
                kind: "friction",
                route: "/api/v1/portal/:token/upload",
                category: "verifier_fail",
                rule: `${check.check}:${DEMO_TEMPLATES.some(t => t.slots.some(s => s.slotId === slotId)) ? slotId : "custom"}`,
                message: verificationDetail(check),
              });
            }
          }
          return jsonResponse({
            ok: true,
            ...result,
            uploadedDocument: projectDocumentRecord(result.uploadedDocument, callerRole),
            portal: projectPortalSnapshot(result.portal, callerRole),
          });
        }

        if (method === "POST" && action === "apply-proposal") {
          const body = await readBoundedJson(request);
          const proposalToken = typeof body.proposalToken === "string" ? body.proposalToken.trim() : "";
          const expectedRevision = typeof body.expectedRevision === "number" ? body.expectedRevision : Number(body.expectedRevision);
          const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
            ? body.idempotencyKey.trim().slice(0, 128)
            : undefined;
          if (!proposalToken || !Number.isInteger(expectedRevision) || expectedRevision < 1) {
            return jsonResponse({ ok: false, error: "Provide proposalToken and valid integer expectedRevision." }, 400);
          }
          const applied = await stub.applySignedProposalByToken({
            token,
            proposalToken,
            expectedRevision,
            callerRole,
            callerActor: reviewerSession ? reviewerSession.actor : "External Client",
            idempotencyKey,
          });
          if (!applied.ok) {
            return jsonResponse(
              {
                ok: false,
                error: applied.error,
                ...(applied.portal ? { portal: projectPortalSnapshot(applied.portal, callerRole) } : {}),
              },
              applied.status,
            );
          }
          return jsonResponse({
            ok: true,
            portal: projectPortalSnapshot(applied.portal, callerRole),
            appliedDecision: applied.appliedDecision,
          });
        }

        if (method === "POST" && action === "sync-retry") {
          if (callerRole !== "reviewer") {
            return jsonResponse({ ok: false, error: "Workspace reviewer session required to retry monday.com sync." }, 403);
          }
          const body = await readBoundedJson(request);
          const mondayApiTokenOverride =
            typeof body.mondayApiToken === "string" ? body.mondayApiToken : undefined;
          const retryRes = await stub.retryMondaySyncByToken({ token, mondayApiTokenOverride });
          if (!retryRes.ok) {
            return jsonResponse({ ok: false, error: retryRes.error }, retryRes.status);
          }
          return jsonResponse({ ok: true, portal: projectPortalSnapshot(retryRes.portal, "reviewer") });
        }

        if (method === "POST" && action === "chat") {
          const body = await readBoundedJson(request);
          const message = typeof body.message === "string" ? body.message : "";
          const logExceptionSlotId =
            typeof body.logExceptionSlotId === "string" ? body.logExceptionSlotId : undefined;
          const forceDeterministic = body.forceDeterministic === true;

          const result = await stub.chatWithAssistantByToken({
            token,
            message,
            logExceptionSlotId,
            actorRole: callerRole,
            forceDeterministic,
          });
          return jsonResponse({
            ok: true,
            ...result,
            portal: projectPortalSnapshot(result.portal, callerRole),
          });
        }

        if (method === "POST" && action === "exception") {
          const body = await readBoundedJson(request);
          const slotId = typeof body.slotId === "string" ? body.slotId.trim() : "";
          const reason = typeof body.reason === "string" ? body.reason : "";
          const reportedBy = reviewerSession
            ? reviewerSession.actor
            : typeof body.reportedBy === "string"
              ? body.reportedBy
              : undefined;
          const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
            ? body.idempotencyKey.trim().slice(0, 128)
            : undefined;
          if (!slotId) {
            return jsonResponse({ ok: false, error: "Specify slotId when logging an exception explanation." }, 400);
          }
          const result = await stub.logSlotExceptionByToken({
            token,
            slotId,
            reason,
            reportedBy,
            actorRole: callerRole,
            idempotencyKey,
          });
          return jsonResponse({
            ok: true,
            ...result,
            portal: projectPortalSnapshot(result.portal, callerRole),
          });
        }

        if (method === "POST" && action === "finalize") {
          const body = await readBoundedJson(request);
          // Restrict mondayApiToken override strictly to authenticated workspace reviewers
          const mondayApiTokenOverride =
            callerRole === "reviewer" && typeof body.mondayApiToken === "string"
              ? body.mondayApiToken
              : undefined;
          const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
            ? body.idempotencyKey.trim().slice(0, 128)
            : undefined;
          const result = await stub.finalizePortalByToken({
            token,
            mondayApiTokenOverride,
            idempotencyKey,
            actorRole: callerRole,
            actorName: reviewerSession ? reviewerSession.actor : undefined,
          });
          const ownInput = !excludedRunRequest(request) && !markedTraffic(body) &&
            result.portal.slots.some(slot => slot.uploads.length > 0) && !sampleDocuments(result.portal);
          if (evalToken && ownInput && !samplePortal(result.portal)) capture(ctx, request, evalToken, {
            action: "finalize", itemCount: result.portal.slots.length,
          });
          emitOpsTelemetry(request, ctx, {
            kind: "funnel",
            route: "/api/v1/portal/:token/finalize",
            stage: ownInput ? "real_run" : "sample_run",
            context: "packet_finalized",
          });
          const projected = projectPortalSnapshot(result.portal, callerRole);
          return jsonResponse({
            ok: true,
            portal: projected,
            packet: projected.packet ?? result.packet,
          });
        }
      }

      return jsonResponse(
        {
          ok: false,
          error: `Route '${method} ${pathname}' does not exist on ClearIntake.`,
        },
        404,
      );
      } catch (err) {
        const expected = isExpectedClientError(err);
        const status =
          err instanceof PayloadTooLargeError
            ? 413
            : err instanceof Error && /invalid|expired|revoked/i.test(err.message)
              ? 404
              : err instanceof Error && /Cannot finalize yet|Idempotency key was already used|Portal is already finalized/i.test(err.message)
                ? 409
                : expected
                  ? 400
                  : 500;
        const message = err instanceof Error ? err.message : String(err);
        if (status >= 500) {
          reportUnhandledWorkerError(request, ctx, err, `${request.method} ${pathname}`);
        }
        console.error(
          JSON.stringify({
            message: "request_failed",
            method: request.method,
            path: sanitizeTelemetryRoute(pathname),
            status,
            error: message,
          }),
        );
        return jsonResponse({ ok: false, error: message }, status);
      }
    } catch (fatalErr) {
      reportUnhandledWorkerError(request, ctx, fatalErr, "top_level_fetch");
      const message = fatalErr instanceof Error ? fatalErr.message : "Internal server error.";
      return jsonResponse({ ok: false, error: message }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const response = await routes.fetch(request, env, ctx);
    return request.method === "HEAD" ? new Response(null, response) : response;
  },
} satisfies ExportedHandler<Env>;

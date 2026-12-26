import { buildSafeContentPreview } from "./pii";
import { CLEARINTAKE_APP_SLUG as app, isCrawlerRequest, shouldSkipTelemetry } from "./telemetry";
import { buildPortalSamplePayloads, DEMO_TEMPLATES } from "./templates";
import type { PortalSnapshot } from "./types";

function post(token: string, endpoint: "price-feedback" | "real-runs", body: string) {
  return fetch("https://ops.pistacks.com/v1/evals/" + endpoint, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body,
  });
}

export async function forwardFeedback(data: Record<string, unknown>, token?: string) {
  const reply = (status: number) => Response.json({ ok: status === 202 }, { status });
  const { email = "", targetPrice = "", note = "" } = data;
  if (Object.keys(data).some(key => !["email", "targetPrice", "note"].includes(key)) ||
      typeof email !== "string" || email.length > 254 ||
      typeof targetPrice !== "string" || targetPrice.length > 120 ||
      typeof note !== "string" || note.length > 1000 || !(targetPrice.trim() || note.trim())) return reply(400);
  const address = email.trim();
  if (address && (!/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(address) ||
      address.startsWith(".") || address.includes("..") || address.includes(".@"))) return reply(400);
  if (!token) return reply(503);
  try {
    // Ops requires an address. The reserved .invalid domain cannot receive mail.
    const response = await post(token, "price-feedback", JSON.stringify({
      app, email: address || "anonymous@clearintake.invalid", targetPrice: targetPrice.trim(), note: note.trim(),
    }));
    return reply(response.ok ? 202 : response.status === 429 ? 429 : 502);
  } catch {
    return reply(502);
  }
}

const routes = {
  compile: "/api/v1/compile-template",
  create: "/api/v1/portals",
  upload: "/api/v1/portal/:token/upload",
  finalize: "/api/v1/portal/:token/finalize",
  verify_business_identifiers: "/mcp",
  verify_statement_month_coverage: "/mcp",
} as const;

// Check parsed metadata on both REST bodies and nested MCP arguments, including mixed batches.
export function markedTraffic(value: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) => {
    const name = key.toLowerCase().replace(/[-_]/g, "");
    if (/^(?:is)?(?:sample|seed|seeded|demo|preview|internal|qa|replay|synthetic)(?:run|data)?$/.test(name) &&
        (item === true || item === 1 || (typeof item === "string" && /^(1|true|yes)$/i.test(item)))) return true;
    if (typeof item === "string" && /^(?:mode|source|label|environment|filename|itemid|documenttext|prompt)$/.test(name) &&
        /(?:^|[\s_.:-])(?:sample|seed|seeded|demo|preview|internal|qa|replay)(?:$|[\s_.:-])/i.test(item)) return true;
    return markedTraffic(item, depth + 1);
  });
}

export function seeded(workspace: string, prompt: string) {
  return /(?:^|[-_.: ])(?:sample|seed(?:ed)?|demo|preview)(?:$|[-_.: ])/i.test(workspace) ||
    DEMO_TEMPLATES.some(t => t.sourcePrompt.trim() === prompt.trim());
}

export function samplePortal(portal: PortalSnapshot) {
  if (seeded(portal.workspaceId, portal.template.sourcePrompt) || portal.template.templateId.startsWith("tpl_demo_") ||
      portal.clientEntityName === "Acme Logistics Pvt Ltd" || portal.mondayItemId === "99201455" ||
      markedTraffic({ itemId: portal.mondayItemId, prompt: portal.template.sourcePrompt })) return true;
  return sampleDocuments(portal);
}

// A built-in checklist can receive original documents. Check the submitted files separately.
export function sampleDocuments(portal: PortalSnapshot, uploads = portal.slots.flatMap(slot => slot.uploads)) {
  // The studio pre-fills this workspace even for new client links.
  const source = portal.workspaceId === "ws-clearintake-demo" ? "" : portal.workspaceId;
  if (portal.clientEntityName === "Acme Logistics Pvt Ltd" || markedTraffic({ itemId: portal.mondayItemId, source })) return true;
  const samples = Object.values(buildPortalSamplePayloads(portal.clientEntityName)).flat();
  return uploads.some(doc =>
    /^(sample|demo|seed|preview)/i.test(doc.originalFilename) ||
    samples.some(s =>
      s.filename === doc.originalFilename ||
      s.content.trim().slice(0, 320) === doc.contentPreview ||
      buildSafeContentPreview(s.content, 320) === doc.contentPreview
    ));
}

export function excludedRunRequest(request: Request, knownMcpClient = false) {
  const h = request.headers;
  if (shouldSkipTelemetry(request) || isCrawlerRequest(request, knownMcpClient) ||
      ["X-ClearIntake-Sample", "X-PiStack-Sample", "X-PiStack-QA", "X-Preview", "X-Ops-Telemetry-Test"]
        .some(key => h.has(key)) ||
      /preview|playwright|uptime|monitor|phantomjs/i.test(h.get("user-agent") ?? "") ||
      ["Purpose", "Sec-Purpose", "X-Purpose", "X-Moz", "X-Request-Purpose"]
        .some(key => /preview|prefetch|prerender/i.test(h.get(key) ?? ""))) return true;
  return [request.url, h.get("referer")].some(value => {
    if (!value) return false;
    if (!URL.canParse(value)) return true;
    const url = new URL(value);
    return url.protocol !== "https:" || /\.workers\.dev$|\.pages\.dev$|^preview\./i.test(url.hostname) ||
      ["qa", "internal", "preview", "sample", "seed", "seeded", "replay", "demo"].some(key => url.searchParams.has(key));
  });
}

interface Run {
  action: keyof typeof routes;
  itemCount: number;
  passed?: boolean;
  findingCount?: number;
}

export function capture(ctx: ExecutionContext | undefined, request: Request, token: string | undefined, run: Run) {
  if (!ctx || !token || !run.itemCount) return;
  ctx.waitUntil(sendRun(request, token, run).catch(() => {}));
}

async function sendRun(request: Request, token: string, run: Run) {
  if (excludedRunRequest(request)) return;
  const body = JSON.stringify({
    app, runId: crypto.randomUUID(), route: routes[run.action],
    inputPayload: { action: run.action, itemCount: run.itemCount },
    outputPayload: { passed: run.passed, findingCount: run.findingCount },
  });
  if (new TextEncoder().encode(body).length < 65536) await post(token, "real-runs", body);
}

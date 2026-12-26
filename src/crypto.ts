const HEX_CHARS = "0123456789abcdef";

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += HEX_CHARS[b >> 4]! + HEX_CHARS[b & 0x0f]!;
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function generateSigningKeyHex(byteLength = 32): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeBase64Url(encoded: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

export async function sha256Hex(content: string | ArrayBuffer): Promise<string> {
  const data = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

async function importHmacKey(secretMaterial: string): Promise<CryptoKey> {
  const keyBytes = new TextEncoder().encode(secretMaterial);
  return crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/**
 * Portal Token Format: ci1.<base64url(workspaceId)>.<portalId>.<hmacHex>
 * Self-routes deterministically to the workspace's IntakePortalDO while verifying
 * full 256-bit HMAC-SHA256 integrity via constant-time Web Crypto subtle.verify.
 */
export async function signPortalToken(params: {
  workspaceId: string;
  portalId: string;
  signingKeyHex: string;
  pepper?: string;
}): Promise<string> {
  const wsSegment = encodeBase64Url(params.workspaceId);
  const key = await importHmacKey(`${params.signingKeyHex}:${params.pepper ?? ""}`);
  const payload = new TextEncoder().encode(`ci1:${params.workspaceId}:${params.portalId}`);
  const sig = await crypto.subtle.sign("HMAC", key, payload);
  const sigHex = bytesToHex(new Uint8Array(sig));
  return `ci1.${wsSegment}.${params.portalId}.${sigHex}`;
}

export interface ParsedPortalToken {
  workspaceId: string;
  portalId: string;
  signatureHex: string;
}

export function parsePortalTokenRouting(token: string): ParsedPortalToken | null {
  const trimmed = token.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 4 || parts[0] !== "ci1") {
    return null;
  }
  const [, wsSegment, portalId, signatureHex] = parts;
  if (!wsSegment || !portalId || !signatureHex) {
    return null;
  }
  if (!/^ptl_[0-9a-f]{16}$/.test(portalId) || !/^[0-9a-f]{64}$/.test(signatureHex)) {
    return null;
  }
  const workspaceId = decodeBase64Url(wsSegment);
  if (!workspaceId || workspaceId.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(workspaceId)) {
    return null;
  }
  return { workspaceId, portalId, signatureHex };
}

export async function verifyPortalTokenSignature(params: {
  token: string;
  expectedWorkspaceId: string;
  signingKeyHex: string;
  pepper?: string;
}): Promise<ParsedPortalToken | null> {
  const parsed = parsePortalTokenRouting(params.token);
  if (!parsed || parsed.workspaceId !== params.expectedWorkspaceId) {
    return null;
  }
  const sigBytes = hexToBytes(parsed.signatureHex);
  if (!sigBytes) {
    return null;
  }
  const key = await importHmacKey(`${params.signingKeyHex}:${params.pepper ?? ""}`);
  const payload = new TextEncoder().encode(`ci1:${parsed.workspaceId}:${parsed.portalId}`);
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, payload);
  return ok ? parsed : null;
}

export async function verifyHmacSha256Hex(
  secret: string,
  payloadText: string,
  providedHexSignature: string,
): Promise<boolean> {
  const cleanHex = providedHexSignature.trim().replace(/^sha256=/i, "");
  const sigBytes = hexToBytes(cleanHex);
  if (!sigBytes || sigBytes.length !== 32) {
    return false;
  }
  const key = await importHmacKey(secret);
  const data = new TextEncoder().encode(payloadText);
  return crypto.subtle.verify("HMAC", key, sigBytes, data);
}

function decodeBase64(value: string) {
  try {
    return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export async function verifyBillingWebhook(secret: string, headers: Headers, body: string) {
  const signature = headers.get("webhook-signature") || "";
  const direct = headers.get("x-webhook-signature") || signature;
  if (await verifyHmacSha256Hex(secret, body, direct)) return true;

  return verifyStandardWebhook(secret, headers, new TextEncoder().encode(body));
}

export async function verifyStandardWebhook(secret: string, headers: Headers, body: Uint8Array) {
  if (!secret.trim()) return false;
  const signature = headers.get("webhook-signature") || "";
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  if (!id || !/^[A-Za-z0-9_-]{1,200}$/.test(id) || !timestamp || !/^\d+$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;

  const encoder = new TextEncoder();
  const prefix = encoder.encode(`${id}.${timestamp}.`);
  const message = new Uint8Array(prefix.length + body.length);
  message.set(prefix);
  message.set(body, prefix.length);
  const keys = [encoder.encode(secret)];
  if (secret.startsWith("whsec_")) {
    const decoded = decodeBase64(secret.slice(6));
    if (!decoded?.length) return false;
    keys.push(decoded);
  }
  const signatures = signature.split(/\s+/)
    .filter((part) => /^v1,[A-Za-z0-9+/]{43}=$/.test(part))
    .slice(0, 8)
    .map((part) => decodeBase64(part.slice(3)));
  for (const bytes of keys) {
    const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    for (const sig of signatures) {
      if (sig?.length === 32 && await crypto.subtle.verify("HMAC", key, sig, message)) return true;
    }
  }
  return false;
}

/**
 * Signed Workspace Reviewer Session Token:
 * rvs1.<base64url(jsonPayload)>.<hmacHex>
 */
export interface ReviewerSessionPayload {
  workspaceId: string;
  actor: string;
  role: "reviewer";
  source: "standalone" | "monday";
  exp: number; // epoch ms
}

export async function signReviewerSession(params: {
  payload: ReviewerSessionPayload;
  signingKeyHex: string;
  pepper?: string;
}): Promise<string> {
  const encoded = encodeBase64Url(JSON.stringify(params.payload));
  const key = await importHmacKey(`rvs1:${params.signingKeyHex}:${params.pepper ?? ""}`);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
  return `rvs1.${encoded}.${bytesToHex(new Uint8Array(sig))}`;
}

export function parseReviewerSessionRouting(token: string): ReviewerSessionPayload | null {
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "rvs1") return null;
  const decoded = decodeBase64Url(parts[1]!);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(decoded) as Partial<ReviewerSessionPayload>;
    if (
      typeof parsed.workspaceId !== "string" ||
      typeof parsed.actor !== "string" ||
      parsed.role !== "reviewer" ||
      (parsed.source !== "standalone" && parsed.source !== "monday") ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    return parsed as ReviewerSessionPayload;
  } catch {
    return null;
  }
}

export async function verifyReviewerSession(params: {
  token: string;
  expectedWorkspaceId: string;
  signingKeyHex: string;
  pepper?: string;
  nowMs?: number;
}): Promise<ReviewerSessionPayload | null> {
  const parts = params.token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "rvs1") return null;
  const payload = parseReviewerSessionRouting(params.token);
  if (!payload || payload.workspaceId !== params.expectedWorkspaceId) return null;
  if (payload.exp <= (params.nowMs ?? Date.now())) return null;
  const sigBytes = hexToBytes(parts[2]!);
  if (!sigBytes || sigBytes.length !== 32) return null;
  const key = await importHmacKey(`rvs1:${params.signingKeyHex}:${params.pepper ?? ""}`);
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(parts[1]!));
  return ok ? payload : null;
}

/**
 * Verifies a monday.com sessionToken JWT signed with HS256 using MONDAY_SIGNING_SECRET.
 */
export async function verifyMondaySessionJwt(
  jwt: string,
  signingSecret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ accountId: string; userId: string } | null> {
  if (!signingSecret.trim()) return null;
  const parts = jwt.trim().split(".");
  if (parts.length !== 3) return null;
  const headerStr = decodeBase64Url(parts[0]!);
  const payloadStr = decodeBase64Url(parts[1]!);
  const sigBase64 = parts[2]!.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((parts[2]!.length + 3) % 4);
  const sigBytes = decodeBase64(sigBase64);
  if (!headerStr || !payloadStr || !sigBytes) return null;
  try {
    const header = JSON.parse(headerStr) as { alg?: string };
    if (header.alg !== "HS256") return null;
    const key = await importHmacKey(signingSecret);
    const ok = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!ok) return null;
    const payload = JSON.parse(payloadStr) as {
      exp?: number;
      dat?: { account_id?: string | number; user_id?: string | number };
      account_id?: string | number;
      user_id?: string | number;
    };
    if (typeof payload.exp !== "number" || payload.exp <= nowSec) return null;
    const accountId = payload.dat?.account_id ?? payload.account_id;
    const userId = payload.dat?.user_id ?? payload.user_id;
    if (!accountId || !userId) return null;
    return { accountId: String(accountId), userId: String(userId) };
  } catch {
    return null;
  }
}

/**
 * Derives an opaque, deterministic advisor room ID without ever leaking bearer tokens.
 */
export async function deriveAdvisorRoomId(params: {
  workspaceId: string;
  scopeId: string; // portalId or "studio"
  audience: "client" | "reviewer" | "demo";
  secretMaterial: string;
}): Promise<string> {
  const key = await importHmacKey(`room:${params.secretMaterial}`);
  const data = new TextEncoder().encode(`${params.audience}:${params.workspaceId}:${params.scopeId}`);
  const sig = await crypto.subtle.sign("HMAC", key, data);
  const hex24 = bytesToHex(new Uint8Array(sig)).slice(0, 24);
  return `${params.audience}_${hex24}`;
}

export interface AdvisorTicketPayload {
  roomId: string;
  workspaceId: string;
  portalId: string | null;
  audience: "client" | "reviewer" | "demo";
  actor: string;
  exp: number;
}

export async function signAdvisorTicket(
  payload: AdvisorTicketPayload,
  secretMaterial: string,
): Promise<string> {
  const encoded = encodeBase64Url(JSON.stringify(payload));
  const key = await importHmacKey(`adv1:${secretMaterial}`);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
  return `adv1.${encoded}.${bytesToHex(new Uint8Array(sig))}`;
}

export async function verifyAdvisorTicket(
  ticket: string,
  secretMaterial: string,
  nowMs = Date.now(),
): Promise<AdvisorTicketPayload | null> {
  const parts = ticket.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "adv1") return null;
  const decoded = decodeBase64Url(parts[1]!);
  const sigBytes = hexToBytes(parts[2]!);
  if (!decoded || !sigBytes || sigBytes.length !== 32) return null;
  const key = await importHmacKey(`adv1:${secretMaterial}`);
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(parts[1]!));
  if (!ok) return null;
  try {
    const parsed = JSON.parse(decoded) as Partial<AdvisorTicketPayload>;
    if (
      typeof parsed.roomId !== "string" ||
      typeof parsed.workspaceId !== "string" ||
      (parsed.audience !== "client" && parsed.audience !== "reviewer" && parsed.audience !== "demo") ||
      typeof parsed.actor !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowMs
    ) {
      return null;
    }
    return {
      roomId: parsed.roomId,
      workspaceId: parsed.workspaceId,
      portalId: typeof parsed.portalId === "string" ? parsed.portalId : null,
      audience: parsed.audience,
      actor: parsed.actor,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export interface SignedProposalPayload {
  proposalId: string;
  action: "client_exception" | "reviewer_waiver" | "verify_override" | "flag_deficiency";
  workspaceId: string;
  portalId: string;
  slotId: string;
  evidenceUploadId?: string;
  evidenceHash?: string;
  reason: string;
  overrideFields?: {
    entityName?: string;
    expirationDate?: string;
    taxId?: string;
  };
  expectedRevision: number;
  exp: number;
}

export async function signProposalToken(
  payload: SignedProposalPayload,
  secretMaterial: string,
): Promise<string> {
  const encoded = encodeBase64Url(JSON.stringify(payload));
  const key = await importHmacKey(`prop1:${secretMaterial}`);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
  return `prop1.${encoded}.${bytesToHex(new Uint8Array(sig))}`;
}

export async function verifyProposalToken(
  token: string,
  secretMaterial: string,
  nowMs = Date.now(),
): Promise<SignedProposalPayload | null> {
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "prop1") return null;
  const decoded = decodeBase64Url(parts[1]!);
  const sigBytes = hexToBytes(parts[2]!);
  if (!decoded || !sigBytes || sigBytes.length !== 32) return null;
  const key = await importHmacKey(`prop1:${secretMaterial}`);
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(parts[1]!));
  if (!ok) return null;
  try {
    const parsed = JSON.parse(decoded) as Partial<SignedProposalPayload>;
    if (
      typeof parsed.proposalId !== "string" ||
      typeof parsed.action !== "string" ||
      typeof parsed.workspaceId !== "string" ||
      typeof parsed.portalId !== "string" ||
      typeof parsed.slotId !== "string" ||
      typeof parsed.reason !== "string" ||
      typeof parsed.expectedRevision !== "number" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowMs
    ) {
      return null;
    }
    return parsed as SignedProposalPayload;
  } catch {
    return null;
  }
}

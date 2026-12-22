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

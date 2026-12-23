export function decodeCsv(bytes: ArrayBuffer): string {
  const prefix = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (prefix[0] === 0xff && prefix[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (prefix[0] === 0xfe && prefix[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // Legacy Windows Excel exports can contain £, nonbreaking spaces and en dashes.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

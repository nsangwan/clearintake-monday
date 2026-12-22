export function decodeCsv(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // Legacy Windows Excel exports can contain £, nonbreaking spaces and en dashes.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

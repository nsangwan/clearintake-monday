// Only uncompressed PDF text operators are supported. Never treat metadata,
// object numbers or runs of printable bytes in compressed streams as dates.
export function pdfText(bytes: ArrayBuffer): string {
  const raw = new TextDecoder("windows-1252").decode(bytes);
  if (!raw.startsWith("%PDF-")) return new TextDecoder().decode(bytes);
  const chunks: string[] = [];
  for (const stream of raw.matchAll(/\bstream\r?\n([\s\S]*?)endstream/g)) {
    for (const block of stream[1]!.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      for (const op of block[1]!.matchAll(/\(([^()\\]*)\)\s*Tj|\[([^\[\]]*)\]\s*TJ/g)) {
        chunks.push(op[1] ?? [...op[2]!.matchAll(/\(([^()\\]*)\)/g)].map(m => m[1]).join(""));
      }
    }
  }
  return chunks.join(" ");
}

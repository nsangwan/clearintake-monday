export interface PdfExtraction {
  text: string;
  pageCount: number | null;
  textPageCount: number;
  status: "complete" | "partial" | "scanned" | "unsupported";
  warnings: string[];
}

const MAX_PDF_COMPRESSED_BYTES = 524_288; // 512 KiB
const MAX_PDF_DECOMPRESSED_TOTAL_BYTES = 4 * 1024 * 1024; // 4 MiB cumulative
function extractBalancedEnclosingDict(latin1: string, streamKeywordIndex: number): string {
  // Walk backwards from `stream` skipping whitespace to find closing `>>`
  let end = streamKeywordIndex - 1;
  while (end >= 0 && /\s/.test(latin1[end]!)) end--;
  if (end < 1 || latin1[end] !== ">" || latin1[end - 1] !== ">") return "";
  let depth = 0;
  for (let i = end; i >= 1; i--) {
    if (latin1[i] === ">" && latin1[i - 1] === ">") {
      depth++;
      i--;
    } else if (latin1[i] === "<" && latin1[i - 1] === "<") {
      depth--;
      if (depth === 0) {
        return latin1.slice(i - 1, end + 1);
      }
      i--;
    }
  }
  return "";
}

function parseStreamFilters(dictSlice: string): string[] {
  const filters: string[] = [];
  const arrMatch = /\/Filter\s*\[([^\]]*)\]/.exec(dictSlice);
  if (arrMatch?.[1]) {
    for (const f of arrMatch[1].matchAll(/\/([A-Za-z0-9]+)/g)) {
      filters.push(f[1]!);
    }
    return filters;
  }
  const singleMatch = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(dictSlice);
  if (singleMatch?.[1]) {
    filters.push(singleMatch[1]);
  }
  return filters;
}

const MAX_PDF_STREAMS = 200;

function decodePdfLiteral(raw: string): string {
  return raw.replace(
    /\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g,
    (_match, esc: string) => {
      if (esc === "n") return "\n";
      if (esc === "r") return "\r";
      if (esc === "t") return "\t";
      if (esc === "b") return "\b";
      if (esc === "f") return "\f";
      if (esc === "(" || esc === ")" || esc === "\\") return esc;
      if (/^\r?\n$/.test(esc)) return "";
      const octal = Number.parseInt(esc, 8);
      return Number.isNaN(octal) ? "" : String.fromCharCode(octal);
    },
  );
}

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (!clean || clean.length > 8192) return "";
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    const val = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(val)) return "";
    bytes[i] = val;
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16BE BOM
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    }
    return out;
  }
  return new TextDecoder("windows-1252").decode(bytes);
}

function extractTextOperators(content: string): string[] {
  const chunks: string[] = [];
  for (const block of content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    const body = block[1] ?? "";
    // Match (literal) Tj, <hex> Tj, and [...] TJ
    const opRe =
      /\(((?:\\.|[^()\\])*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj|\[([\s\S]*?)\]\s*TJ/g;
    for (const op of body.matchAll(opRe)) {
      if (op[1] !== undefined) {
        chunks.push(decodePdfLiteral(op[1]));
      } else if (op[2] !== undefined) {
        chunks.push(decodePdfHexString(op[2]));
      } else if (op[3] !== undefined) {
        const inner: string[] = [];
        for (const item of op[3].matchAll(/\(((?:\\.|[^()\\])*)\)|<([0-9A-Fa-f\s]+)>/g)) {
          if (item[1] !== undefined) inner.push(decodePdfLiteral(item[1]));
          else if (item[2] !== undefined) inner.push(decodePdfHexString(item[2]));
        }
        if (inner.length > 0) chunks.push(inner.join(""));
      }
    }
  }
  return chunks;
}

async function inflateBounded(
  compressed: Uint8Array,
  format: "deflate" | "deflate-raw",
  remainingBudget: number,
): Promise<{ bytes: Uint8Array; truncated: boolean } | null> {
  if (remainingBudget <= 0) return null;
  try {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    const writePromise = writer.write(compressed as BufferSource).then(() => writer.close()).catch(() => {});
    const reader = ds.readable.getReader();
    const outChunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        if (total + value.byteLength > remainingBudget) {
          truncated = true;
          await reader.cancel("PDF decompression budget exceeded").catch(() => {});
          break;
        }
        outChunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of outChunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return { bytes: merged, truncated };
  } catch {
    return null;
  }
}

/**
 * Synchronous uncompressed PDF text operator extractor retained for backward compatibility.
 * Never treats metadata, object numbers, or runs of printable bytes in compressed streams as dates.
 */
export function pdfText(bytes: ArrayBuffer): string {
  const raw = new TextDecoder("windows-1252").decode(bytes);
  if (!raw.startsWith("%PDF-")) return new TextDecoder().decode(bytes);
  const chunks: string[] = [];
  for (const stream of raw.matchAll(/\bstream\r?\n([\s\S]*?)endstream/g)) {
    chunks.push(...extractTextOperators(stream[1]!));
  }
  return chunks.join(" ");
}

/**
 * Bounded async PDF extractor supporting uncompressed AND FlateDecode streams,
 * hex strings, octal escapes, AcroForm /V field values, encrypted/scanned detection,
 * and strict verified page count semantics (null when partial/unsupported).
 */
export async function extractPdfText(bytes: ArrayBuffer): Promise<PdfExtraction> {
  const warnings: string[] = [];
  if (bytes.byteLength > MAX_PDF_COMPRESSED_BYTES) {
    return {
      text: "",
      pageCount: null,
      textPageCount: 0,
      status: "unsupported",
      warnings: [`PDF exceeds maximum allowed size of ${MAX_PDF_COMPRESSED_BYTES} bytes.`],
    };
  }

  const u8 = new Uint8Array(bytes);
  // Decode raw PDF structure as latin1/windows-1252 so byte offsets match 1:1 with string indices
  let latin1 = "";
  for (let i = 0; i < u8.length; i++) {
    latin1 += String.fromCharCode(u8[i]!);
  }

  if (!latin1.startsWith("%PDF-")) {
    const plain = new TextDecoder().decode(bytes);
    return {
      text: plain,
      pageCount: null,
      textPageCount: plain.trim() ? 1 : 0,
      status: "complete",
      warnings: [],
    };
  }

  if (/\/Encrypt\b/.test(latin1)) {
    return {
      text: "",
      pageCount: null,
      textPageCount: 0,
      status: "unsupported",
      warnings: ["PDF is password-protected or encrypted. Upload an unlocked PDF or paste the text."],
    };
  }

  const hasObjectStreams = /\/Type\s*\/ObjStm\b/.test(latin1);
  const hasUnsupportedFilter = /\/Filter\s*(?:\[\s*)?\/(?:LZWDecode|ASCII85Decode|CCITTFaxDecode|JBIG2Decode|JPXDecode)\b/.test(
    latin1,
  );
  const hasImageXObject = /\/Subtype\s*\/Image\b/.test(latin1);

  const chunks: string[] = [];
  let textStreamsFound = 0;
  let remainingBudget = MAX_PDF_DECOMPRESSED_TOTAL_BYTES;
  let streamCount = 0;
  let partial = false;

  // Locate each stream...endstream using byte-accurate latin1 indices
  const streamRe = /stream(?:\r\n|\n|\r)/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(latin1)) !== null) {
    streamCount++;
    if (streamCount > MAX_PDF_STREAMS) {
      partial = true;
      warnings.push("PDF exceeded maximum stream inspection limit.");
      break;
    }

    const streamStart = m.index + m[0].length;
    const endIdx = latin1.indexOf("endstream", streamStart);
    if (endIdx < 0) {
      partial = true;
      break;
    }

    // Trim trailing CR/LF before endstream
    let streamEnd = endIdx;
    if (streamEnd > streamStart && latin1.charCodeAt(streamEnd - 1) === 10) streamEnd--;
    if (streamEnd > streamStart && latin1.charCodeAt(streamEnd - 1) === 13) streamEnd--;

    // Parse balanced enclosing `<< ... >>` stream dictionary (handles nested /DecodeParms << ... >>)
    const dictSlice = extractBalancedEnclosingDict(latin1, m.index);
    const hasFilterKey = /\/Filter\b/.test(dictSlice);
    const filters = parseStreamFilters(dictSlice);
    const isImage = /\/Subtype\s*\/Image\b/.test(dictSlice);
    const isFlate = hasFilterKey && filters.length === 1 && filters[0] === "FlateDecode";
    // Any /Filter declaration that is NOT strictly /FlateDecode (including indirect /Filter 3 0 R or /DCTDecode)
    // is unsupported and MUST invalidate verified pageCount BEFORE skipping image streams.
    const streamHasUnsupportedFilter = hasFilterKey && !isFlate;

    if (streamHasUnsupportedFilter) {
      partial = true;
      warnings.push("PDF contains an unsupported or indirect stream filter.");
      streamRe.lastIndex = endIdx + 9;
      continue;
    }
    if (isImage) {
      streamRe.lastIndex = endIdx + 9;
      continue;
    }

    let decodedContent = "";
    if (isFlate) {
      const sliceBytes = u8.subarray(streamStart, streamEnd);
      const res =
        (await inflateBounded(sliceBytes, "deflate", remainingBudget)) ??
        (await inflateBounded(sliceBytes, "deflate-raw", remainingBudget));
      if (!res) {
        partial = true;
      } else if (res.truncated) {
        remainingBudget = 0;
        partial = true;
        warnings.push("PDF decompressed content exceeded safety limit.");
        break;
      } else {
        remainingBudget -= res.bytes.byteLength;
        decodedContent = new TextDecoder("windows-1252").decode(res.bytes);
      }
    } else {
      const rawLen = streamEnd - streamStart;
      if (rawLen > remainingBudget) {
        remainingBudget = 0;
        partial = true;
        warnings.push("PDF uncompressed stream content exceeded safety limit.");
        break;
      }
      remainingBudget -= rawLen;
      decodedContent = latin1.slice(streamStart, streamEnd);
    }

    if (decodedContent) {
      const ops = extractTextOperators(decodedContent);
      if (ops.length > 0) {
        textStreamsFound++;
        chunks.push(ops.join("\n"));
      }
    }

    streamRe.lastIndex = endIdx + 9;
  }

  // Also extract AcroForm /V (value) fields (e.g., filled IRS W-9 or ACORD 25 form fields)
  for (const fieldMatch of latin1.matchAll(/\/T\s*\(((?:\\.|[^()\\])*)\)\s*(?:\/[A-Za-z0-9]+\s+[^\s/]+\s*)*\/V\s*\(((?:\\.|[^()\\])*)\)/g)) {
    const key = decodePdfLiteral(fieldMatch[1]!).trim();
    const val = decodePdfLiteral(fieldMatch[2]!).trim();
    if (val && val !== "Off") {
      chunks.push(`${key}: ${val}`);
    }
  }

  // Preserve line breaks between extracted PDF blocks so multi-policy rows stay distinct
  const text = chunks
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Strict page count: only trust /Type /Page count when structure has no object streams,
  // no unsupported filters, and extraction is complete
  let verifiedPageCount: number | null = null;
  if (!hasObjectStreams && !hasUnsupportedFilter && !partial) {
    const pageMatches = latin1.match(/\/Type\s*\/Page(?![s\w])/g);
    if (pageMatches && pageMatches.length > 0 && pageMatches.length <= 500) {
      verifiedPageCount = pageMatches.length;
    }
  }

  if (text.length < 20 && hasImageXObject) {
    return {
      text,
      pageCount: null,
      textPageCount: 0,
      status: "scanned",
      warnings: [
        "This PDF appears to be a scanned image without a readable text layer. Export a text-searchable PDF or paste the statement text.",
      ],
    };
  }

  if (text.length === 0 && (hasUnsupportedFilter || partial)) {
    return {
      text: "",
      pageCount: null,
      textPageCount: 0,
      status: "unsupported",
      warnings: [
        ...warnings,
        "Could not extract readable text from this PDF encoding. Export a standard searchable PDF, CSV, or paste the text.",
      ],
    };
  }

  return {
    text,
    pageCount: partial ? null : verifiedPageCount,
    textPageCount: textStreamsFound,
    status: partial ? "partial" : "complete",
    warnings,
  };
}

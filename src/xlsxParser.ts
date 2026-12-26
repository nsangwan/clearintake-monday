export interface ParsedWorkbookSheet {
  name: string;
  rows: string[][];
  hasFormulaCells: boolean;
}

export interface ParsedWorkbook {
  ok: true;
  sheets: ParsedWorkbookSheet[];
  normalizedText: string;
  isTransactionLedger: boolean;
  warnings: string[];
}

export interface WorkbookParseError {
  ok: false;
  error: string;
}

const MAX_ZIP_BYTES = 524_288; // 512 KiB
const MAX_DECOMPRESSED_TOTAL_BYTES = 4 * 1024 * 1024; // 4 MiB
const MAX_ZIP_ENTRIES = 64;
const MAX_TOTAL_CELLS = 20_000;
const MAX_RESOLVED_TEXT_BYTES = 256 * 1024; // 256 KiB cumulative materialized text cap

const DATE_NUMFMT_IDS = new Set([
  14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function excelSerialToIsoDate(serial: number, is1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  // In 1900 date system, Excel treats 1900 as a leap year (fictitious serial day 60 = 1900-02-29)
  let days = Math.floor(serial);
  if (!is1904) {
    if (days === 60) return null;
    if (days > 60) days -= 1;
    const epochUtc = Date.UTC(1899, 11, 31);
    const dt = new Date(epochUtc + days * 86_400_000);
    return dt.toISOString().slice(0, 10);
  }
  const epochUtc = Date.UTC(1904, 0, 1);
  const dt = new Date(epochUtc + days * 86_400_000);
  return dt.toISOString().slice(0, 10);
}

function colRefToIndex(ref: string): number {
  let col = 0;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref.charCodeAt(i);
    if (ch >= 65 && ch <= 90) {
      col = col * 26 + (ch - 64);
    } else {
      break;
    }
  }
  return Math.max(0, col - 1);
}

async function inflateRawBounded(
  compressed: Uint8Array,
  remainingBudget: number,
): Promise<Uint8Array | null> {
  if (remainingBudget <= 0) return null;
  try {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    const writePromise = writer.write(compressed as BufferSource).then(() => writer.close()).catch(() => {});
    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        if (total + value.byteLength > remainingBudget) {
          await reader.cancel("ZIP decompression budget exceeded").catch(() => {});
          return null;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }
    return merged;
  } catch {
    return null;
  }
}

interface ZipEntry {
  name: string;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const XLSX_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = XLSX_CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function parseZipDirectory(buf: ArrayBuffer): { ok: true; entries: Map<string, ZipEntry> } | { ok: false; error: string } {
  if (buf.byteLength < 22 || buf.byteLength > MAX_ZIP_BYTES) {
    return { ok: false, error: "Invalid or oversized XLSX archive." };
  }
  const u8 = new Uint8Array(buf);
  const view = new DataView(buf);

  // Must start with PK\x03\x04
  if (u8[0] !== 0x50 || u8[1] !== 0x4b || u8[2] !== 0x03 || u8[3] !== 0x04) {
    return { ok: false, error: "File is not a valid XLSX ZIP archive." };
  }

  // Locate EOCD (PK\x05\x06) scanning backwards from end (max 65557 bytes)
  const minOff = Math.max(0, buf.byteLength - 65557);
  let eocdOff = -1;
  for (let i = buf.byteLength - 22; i >= minOff; i--) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) {
    return { ok: false, error: "Truncated or malformed XLSX archive (missing ZIP directory)." };
  }

  const diskNum = view.getUint16(eocdOff + 4, true);
  const cdDisk = view.getUint16(eocdOff + 6, true);
  const entryCount = view.getUint16(eocdOff + 10, true);
  const cdSize = view.getUint32(eocdOff + 12, true);
  const cdOffset = view.getUint32(eocdOff + 16, true);

  if (diskNum !== 0 || cdDisk !== 0 || entryCount === 0xffff || cdOffset === 0xffffffff) {
    return { ok: false, error: "Unsupported multi-disk or ZIP64 archive." };
  }
  if (entryCount > MAX_ZIP_ENTRIES) {
    return { ok: false, error: `XLSX archive exceeds maximum entry count (${MAX_ZIP_ENTRIES}).` };
  }
  if (cdOffset + cdSize > eocdOff) {
    return { ok: false, error: "Corrupted XLSX central directory bounds." };
  }

  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false });
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdOffset + cdSize) {
      return { ok: false, error: "Truncated XLSX central directory entry." };
    }
    if (view.getUint32(pos, true) !== 0x02014b50) {
      return { ok: false, error: "Invalid XLSX central directory signature." };
    }
    const flags = view.getUint16(pos + 8, true);
    if ((flags & 0x01) !== 0) {
      return { ok: false, error: "Encrypted XLSX workbooks are not supported." };
    }
    const compressionMethod = view.getUint16(pos + 10, true);
    const entryCrc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    if (pos + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      return { ok: false, error: "Out-of-bounds XLSX entry header." };
    }
    const name = decoder.decode(u8.subarray(pos + 46, pos + 46 + nameLen)).replace(/^\/+/, "");
    if (entries.has(name)) {
      return { ok: false, error: "Duplicate entries detected in XLSX archive." };
    }
    entries.set(name, {
      name,
      compressionMethod,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return { ok: true, entries };
}

async function readZipEntryText(
  buf: ArrayBuffer,
  entry: ZipEntry,
  budget: { remaining: number },
): Promise<string | null> {
  const u8 = new Uint8Array(buf);
  const view = new DataView(buf);
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.byteLength || view.getUint32(off, true) !== 0x04034b50) {
    return null;
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.byteLength) return null;

  let plainBytes: Uint8Array;
  if (entry.compressionMethod === 0) {
    if (entry.compressedSize > budget.remaining) return null;
    plainBytes = u8.subarray(dataStart, dataEnd);
    budget.remaining -= plainBytes.byteLength;
  } else if (entry.compressionMethod === 8) {
    const inflated = await inflateRawBounded(u8.subarray(dataStart, dataEnd), budget.remaining);
    if (!inflated) return null;
    plainBytes = inflated;
    budget.remaining -= plainBytes.byteLength;
  } else {
    return null;
  }

  if (plainBytes.byteLength !== entry.uncompressedSize) {
    return null; // Uncompressed length mismatch
  }
  if (computeCrc32(plainBytes) !== entry.crc32) {
    return null; // CRC-32 integrity check failed
  }

  const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(plainBytes);
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(text)) {
    return null; // Reject DTD / XXE
  }
  return text;
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const parts: string[] = [];
    for (const t of si[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      parts.push(decodeXmlEntities(t[1]!));
    }
    out.push(parts.join(""));
  }
  return out;
}

function parseDateStyleIndices(stylesXml: string): Set<number> {
  const customDateFmtIds = new Set<number>();
  for (const nf of stylesXml.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
    const id = Number.parseInt(nf[1]!, 10);
    const code = decodeXmlEntities(nf[2]!).replace(/"[^"]*"/g, "").toLowerCase();
    if (/[ymd]/.test(code) && !/\[h\]|hh:mm/.test(code)) {
      customDateFmtIds.add(id);
    }
  }
  const dateStyleIndices = new Set<number>();
  const cellXfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml);
  if (cellXfsMatch) {
    let idx = 0;
    for (const xf of cellXfsMatch[1]!.matchAll(/<xf\b([^>]*)\/?>/g)) {
      const attrs = xf[1]!;
      const numFmtMatch = /numFmtId="(\d+)"/.exec(attrs);
      if (numFmtMatch) {
        const fmtId = Number.parseInt(numFmtMatch[1]!, 10);
        if (DATE_NUMFMT_IDS.has(fmtId) || customDateFmtIds.has(fmtId)) {
          dateStyleIndices.add(idx);
        }
      }
      idx++;
    }
  }
  return dateStyleIndices;
}

function csvEscapeCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

/**
 * Parses a valid `.xlsx` workbook with strict bounds on ZIP size, decompressed bytes,
 * cell count, and cumulative materialized text output (preventing shared-string expansion).
 */
export async function parseXlsxWorkbook(buf: ArrayBuffer): Promise<ParsedWorkbook | WorkbookParseError> {
  const dir = parseZipDirectory(buf);
  if (!dir.ok) return dir;

  const budget = { remaining: MAX_DECOMPRESSED_TOTAL_BYTES };
  const workbookEntry = dir.entries.get("xl/workbook.xml");
  const relsEntry = dir.entries.get("xl/_rels/workbook.xml.rels");
  if (!workbookEntry || !relsEntry) {
    return { ok: false, error: "Malformed XLSX workbook (missing workbook.xml or relationships)." };
  }

  const workbookXml = await readZipEntryText(buf, workbookEntry, budget);
  const relsXml = await readZipEntryText(buf, relsEntry, budget);
  if (!workbookXml || !relsXml) {
    return { ok: false, error: "Could not read XLSX workbook metadata or rejected unsafe XML." };
  }

  const is1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/i.test(workbookXml);

  // Map r:id -> target path
  const relTargets = new Map<string, string>();
  for (const rel of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = rel[1]!;
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    if (id && target && !target.startsWith("http") && !target.includes("..")) {
      const normalized = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^xl\//, "")}`;
      relTargets.set(id, normalized);
    }
  }

  // Shared strings & styles (optional entries MUST pass integrity/XXE validation if present)
  let sharedStrings: string[] = [];
  const sharedEntry = dir.entries.get("xl/sharedStrings.xml");
  if (sharedEntry) {
    const sharedXml = await readZipEntryText(buf, sharedEntry, budget);
    if (sharedXml === null) {
      return { ok: false, error: "XLSX sharedStrings.xml failed integrity or XML safety validation." };
    }
    sharedStrings = parseSharedStrings(sharedXml);
  }

  let dateStyleIndices = new Set<number>();
  const stylesEntry = dir.entries.get("xl/styles.xml");
  if (stylesEntry) {
    const stylesXml = await readZipEntryText(buf, stylesEntry, budget);
    if (stylesXml === null) {
      return { ok: false, error: "XLSX styles.xml failed integrity or XML safety validation." };
    }
    dateStyleIndices = parseDateStyleIndices(stylesXml);
  }

  const sheets: ParsedWorkbookSheet[] = [];
  const warnings: string[] = [];
  let totalCells = 0;
  let totalResolvedBytes = 0;

  for (const sh of workbookXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = sh[1]!;
    const state = /\bstate="([^"]+)"/.exec(attrs)?.[1];
    if (state === "hidden" || state === "veryHidden") continue;
    const name = decodeXmlEntities(/\bname="([^"]+)"/.exec(attrs)?.[1] ?? "Sheet");
    const rId = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    const targetPath = rId ? relTargets.get(rId) : undefined;
    const sheetEntry = targetPath ? dir.entries.get(targetPath) : undefined;
    if (!sheetEntry) continue;

    const sheetXml = await readZipEntryText(buf, sheetEntry, budget);
    if (!sheetXml) {
      return { ok: false, error: "XLSX worksheet exceeded safety limits or contained unsafe XML." };
    }

    const rows: string[][] = [];
    let hasFormulaCells = false;

    for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const rowValues: string[] = [];
      for (const cellMatch of rowMatch[1]!.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        totalCells++;
        if (totalCells > MAX_TOTAL_CELLS) {
          return { ok: false, error: `XLSX workbook exceeds maximum supported cell count (${MAX_TOTAL_CELLS}).` };
        }
        const cAttrs = cellMatch[1]!;
        const cBody = cellMatch[2] ?? "";
        const ref = /\br="([A-Z]+)\d+"/.exec(cAttrs)?.[1];
        const colIdx = ref ? colRefToIndex(ref) : rowValues.length;
        if (colIdx > 256) continue;

        const cellType = /\bt="([^"]+)"/.exec(cAttrs)?.[1] ?? "";
        const styleIdxStr = /\bs="(\d+)"/.exec(cAttrs)?.[1];
        const styleIdx = styleIdxStr ? Number.parseInt(styleIdxStr, 10) : -1;

        if (/<f\b/.test(cBody)) {
          hasFormulaCells = true;
        }

        let value = "";
        if (cellType === "inlineStr") {
          const parts: string[] = [];
          for (const t of cBody.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
            parts.push(decodeXmlEntities(t[1]!));
          }
          value = parts.join("");
        } else {
          const vMatch = /<v>([\s\S]*?)<\/v>/.exec(cBody);
          const rawV = vMatch ? decodeXmlEntities(vMatch[1]!) : "";
          if (cellType === "s") {
            const idx = Number.parseInt(rawV, 10);
            value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : "";
          } else if (cellType === "b") {
            value = rawV === "1" ? "TRUE" : "FALSE";
          } else if (cellType === "str" || cellType === "e") {
            value = rawV;
          } else if (rawV !== "" && dateStyleIndices.has(styleIdx)) {
            const serial = Number(rawV);
            value = excelSerialToIsoDate(serial, is1904) ?? rawV;
          } else {
            value = rawV;
          }
        }

        const emptyGapCols = Math.max(0, colIdx - rowValues.length);
        totalResolvedBytes += new TextEncoder().encode(value).byteLength + emptyGapCols + 2;
        if (totalResolvedBytes > MAX_RESOLVED_TEXT_BYTES) {
          return {
            ok: false,
            error: `XLSX materialized text exceeds safety limit (${MAX_RESOLVED_TEXT_BYTES} bytes).`,
          };
        }

        while (rowValues.length < colIdx) rowValues.push("");
        rowValues[colIdx] = value;
      }

      if (rowValues.some((v) => v.trim().length > 0)) {
        rows.push(rowValues);
      }
    }

    if (hasFormulaCells) {
      warnings.push(`Worksheet '${name}' contains cached formula values (formulas are not executed).`);
    }
    sheets.push({ name, rows, hasFormulaCells });
  }

  if (sheets.length === 0) {
    return { ok: false, error: "XLSX workbook contains no readable visible worksheets." };
  }

  // Prefer the first sheet containing a Date transaction header so extractCoveredMonths
  // uses exact CSV transaction-date column evidence (never flattening unrelated notes into months).
  const dateHeaderRe = /^(?:(?:payment|transaction|txn|posting|posted|booking|value)[ _])?date$/i;
  const ledgerSheet = sheets.find((s) =>
    s.rows.some((r) => r.some((cell) => dateHeaderRe.test(cell.trim()))),
  );

  if (ledgerSheet) {
    const csvLines = ledgerSheet.rows.map((r) => r.map(csvEscapeCell).join(","));
    const normalizedText = csvLines.join("\n");
    if (new TextEncoder().encode(normalizedText).byteLength > MAX_RESOLVED_TEXT_BYTES) {
      return { ok: false, error: `XLSX serialized output exceeds safety limit (${MAX_RESOLVED_TEXT_BYTES} bytes).` };
    }
    return {
      ok: true,
      sheets,
      normalizedText,
      isTransactionLedger: true,
      warnings,
    };
  }

  // Non-ledger sheet (e.g. vendor onboarding sheet / tax profile): emit clean key-value / tabular lines
  const lines: string[] = [];
  for (const sheet of sheets) {
    lines.push(`Worksheet: ${sheet.name}`);
    for (const r of sheet.rows) {
      lines.push(r.filter((c) => c.trim().length > 0).join(": "));
    }
  }
  const normalizedText = lines.join("\n");
  if (new TextEncoder().encode(normalizedText).byteLength > MAX_RESOLVED_TEXT_BYTES) {
    return { ok: false, error: `XLSX serialized output exceeds safety limit (${MAX_RESOLVED_TEXT_BYTES} bytes).` };
  }
  return {
    ok: true,
    sheets,
    normalizedText,
    isTransactionLedger: false,
    warnings,
  };
}

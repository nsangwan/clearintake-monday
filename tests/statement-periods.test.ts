import { expect, it } from "vitest";
import { extractCoveredMonths } from "../src/validators";
import { decodeCsv } from "../src/csv";
import { pdfText } from "../src/statementText";

const six = ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"];
it.each([
  "Statement Period: April 2026 - September 2026",
  "Statement Period: 01/04/2026 to 30/09/2026",
  "04/01/2026 through 09/30/2026",
  "01 Apr 2026 – 30 Sep 2026",
  "April 1, 2026 - September 30, 2026",
  "Apr–Sep 2026",
  "2026-04 to 2026-09",
  "2026-04-01—2026-09-30",
])("recognizes %s", text => expect(extractCoveredMonths(text)).toEqual(six));

it.each([
  "31/04/2026 to 30/09/2026",
  "01/04/2026 to 02/09/2026",
  "30/09/2026 to 01/04/2026",
  "31 Apr 2026 to 30 Sep 2026",
  "2026-04-31 to 2026-09-30",
  "September 2026 to April 2026",
  "2026-02-29",
])("rejects invalid or ambiguous %s", text => expect(extractCoveredMonths(text)).toEqual([]));

it("does not interpolate sparse rows or count incidental dates", () => {
  expect(extractCoveredMonths("30/04/2026\n09/30/2026")).toEqual(["2026-04", "2026-09"]);
  expect(extractCoveredMonths("Statement Period: April 2026\nDue 2026-05-12")).toEqual(["2026-04"]);
  expect(extractCoveredMonths("Account summary\nPosted Date;Reference\n01/04/2026;May 2026\n30/09/2026;Jul 2026")).toEqual(["2026-04", "2026-09"]);
});

it.each([true, false])("decodes BOM Excel text exports (little endian %s)", little => {
  const text = "\ufeffDate\tMemo\n04/01/2026\tJune 2026\n09/30/2026\tMay 2026";
  const bytes = new DataView(new ArrayBuffer(text.length * 2));
  for (let i = 0; i < text.length; i++) bytes.setUint16(i * 2, text.charCodeAt(i), little);
  expect(extractCoveredMonths(decodeCsv(bytes.buffer))).toEqual(["2026-04", "2026-09"]);
});

it("reads uncompressed PDF text operators without metadata", () => {
  const raw = "%PDF-1.4\n(Created March 2026)\nstream\nBT (Statement Period:) Tj [(01/04/2026) -1 ( to 30/09/2026)] TJ ET\nendstream";
  expect(extractCoveredMonths(pdfText(new TextEncoder().encode(raw).buffer))).toEqual(six);
});

it.each(["April 1 – September 30, 2026", "01 Apr - 30 Sep 2026"])("shares an explicit end year in %s", range => {
  expect(extractCoveredMonths("Statement Period: " + range)).toEqual(six);
});

it("rejects malformed ISO days, reversed continuations and payment deadlines", () => {
  expect(extractCoveredMonths("2026-04-01 - 2026-09-999")).toEqual([]);
  expect(extractCoveredMonths("Statement Period: 2026-09-30 to\n2026-04-01")).toEqual([]);
  expect(extractCoveredMonths("Statement Period: April 2026\n2026-05-12 Payment due")).toEqual(["2026-04"]);
});

it("keeps CSV memo ranges out of coverage even after a preamble", () => {
  const rows = "Txn Date,Description\n2026-04-01,May 2026 to September 2026";
  expect(extractCoveredMonths(rows)).toEqual(["2026-04"]);
  expect(extractCoveredMonths("Bank\n".repeat(25) + rows)).toEqual(["2026-04"]);
  expect(extractCoveredMonths(rows.replace("Txn Date,Description", "When,Details"), true)).toEqual([]);
  expect(extractCoveredMonths("Statement Period: April 2026 to September 2026\n" + rows + ",extra")).toEqual([]);
});

it.each(["Jan 1 - Jan 31, 2026", "Jan 01 - Jan 31, 2026", "01/2026", "2026-01"])(
  "detects just January for %s", period => {
    expect(extractCoveredMonths("Statement Period: " + period)).toEqual(["2026-01"]);
  });

it.each(["Apr. 01 – Sept. 30, 2026", "01.04.2026 - 30.09.2026", "01 Apr. to 30 Sept. 2026"])(
  "validates regional ranges %s", period => {
    expect(extractCoveredMonths("Statement Period: " + period)).toEqual(six);
  });

it("rejects impossible days, backwards periods and ambiguous regional dates", () => {
  for (const period of ["Apr. 31 – Sept. 30, 2026", "Jan 09 - Jan 08, 2026", "01.04.2026 - 02.09.2026"]) {
    expect(extractCoveredMonths("Statement Period: " + period)).toEqual([]);
  }
});

it("preserves gaps across PDF streams, explicit lists and repeated headers", () => {
  const raw = "%PDF-1.4\n(Created May 2026)\n" + ["04/2026, 2026-06", "Aug. 01 - Sept. 30, 2026"]
    .map(period => "stream\nBT (Statement Period: " + period + ") Tj ET\nendstream").join("\n");
  expect(extractCoveredMonths(pdfText(new TextEncoder().encode(raw).buffer)))
    .toEqual(["2026-04", "2026-06", "2026-08", "2026-09"]);
});

it("never treats transaction memos or payment deadlines as a list of months", () => {
  for (const suffix of ["\n2026-04-01,May 2026 to September 2026,100.00", ", 2026-05-12 payment due"]) {
    expect(extractCoveredMonths("Statement Period: April 2026" + suffix)).toEqual(["2026-04"]);
  }
  expect(extractCoveredMonths("Date,Amount\n30.04.2026,100.00")).toEqual(["2026-04"]);
});

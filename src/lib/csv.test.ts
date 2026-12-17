import { describe, expect, it } from "vitest";
import { detectDelimiter, parseCsv, toCsv } from "./csv";

describe("parseCsv", () => {
  it("parses simple rows", () => {
    expect(parseCsv("a,b,c\n1,2,3\n")).toEqual({ rows: [["a", "b", "c"], ["1", "2", "3"]], error: null });
  });

  it("handles a last line without a line break", () => {
    expect(parseCsv("a,b\n1,2").rows).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("handles CRLF line endings and a BOM", () => {
    expect(parseCsv("\uFEFFa,b\r\n1,2\r\n").rows).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("keeps commas, quotes and line breaks inside quoted fields", () => {
    const csv = 'name,price\n"Milk, full cream","1,250.00"\n"Biscuits ""Lemon""",90\n"Two\nlines",5\n';
    expect(parseCsv(csv).rows).toEqual([
      ["name", "price"],
      ["Milk, full cream", "1,250.00"],
      ['Biscuits "Lemon"', "90"],
      ["Two\nlines", "5"],
    ]);
  });

  it("keeps empty fields", () => {
    expect(parseCsv("a,,c\n,,\n").rows).toEqual([["a", "", "c"], ["", "", ""]]);
  });

  it("keeps blank lines as single empty fields", () => {
    expect(parseCsv("a\n\nb\n").rows).toEqual([["a"], [""], ["b"]]);
  });

  it("returns no rows for an empty file", () => {
    expect(parseCsv("")).toEqual({ rows: [], error: null });
  });

  it("reports an unclosed quote", () => {
    expect(parseCsv('a,b\n"oops,1\n').error).toMatch(/quote/);
  });

  it("treats a quote in the middle of a field as text", () => {
    expect(parseCsv('5" pipe,3\n').rows).toEqual([['5" pipe', "3"]]);
  });

  it("parses semicolon files", () => {
    expect(parseCsv("a;b\n1,5;2\n").rows).toEqual([["a", "b"], ["1,5", "2"]]);
  });
});

describe("detectDelimiter", () => {
  it.each([
    ["a,b,c\n", ","],
    ["a;b;c\n", ";"],
    ["a;b,c\n", ","],
    ["single\n", ","],
  ])("%j -> %s", (text, delimiter) => {
    expect(detectDelimiter(text)).toBe(delimiter);
  });
});

describe("toCsv", () => {
  it("writes plain rows with CRLF", () => {
    expect(toCsv([["day", "total"], ["2026-12-18", "1250.00"]])).toBe("day,total\r\n2026-12-18,1250.00\r\n");
  });
  it("quotes commas, quotes and line breaks", () => {
    expect(toCsv([['Milk, 1L', 'Say "hi"', "a\nb"]])).toBe('"Milk, 1L","Say ""hi""","a\nb"\r\n');
  });
  it("stops formulas but keeps negative numbers", () => {
    expect(toCsv([["=1+1", "+SUM(A1)", "@x", "-12.50", -5, "-x"]])).toBe("'=1+1,'+SUM(A1),'@x,-12.50,-5,'-x\r\n");
  });
  it("round-trips through parseCsv", () => {
    const rows = [["name", "note"], ["Tea, 100g", 'He said "ok"']];
    expect(parseCsv(toCsv(rows)).rows).toEqual(rows);
  });
});

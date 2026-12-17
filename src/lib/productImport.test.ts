import { describe, expect, it } from "vitest";
import { buildImportPreview, productsToImport, type ExistingCatalog } from "./productImport";

const empty: ExistingCatalog = { barcodes: [], productNames: [], categories: [] };
const HEADER = "barcode,name,category,cost_price,sell_price,stock_qty";

function preview(csv: string, existing: ExistingCatalog = empty) {
  const result = buildImportPreview(csv, existing);
  if (!result.ok) throw new Error(`Expected a preview, got: ${result.error}`);
  return result;
}

describe("buildImportPreview: file problems", () => {
  it.each([
    ["", /empty/],
    ["\n\n", /empty/],
    [HEADER + "\n", /no products/],
    ["barcode,title,price\n1,Soap,10\n", /Missing: name, sell_price/],
    ['name,sell_price\n"Soap,10\n', /quote/],
  ])("rejects %j", (csv, message) => {
    const result = buildImportPreview(csv, empty);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(message);
  });

  it("refuses very large files", () => {
    const csv = "name,sell_price\n" + Array.from({ length: 5001 }, (_, i) => `P${i},1`).join("\n");
    expect(buildImportPreview(csv, empty)).toMatchObject({ ok: false });
  });
});

describe("buildImportPreview: valid rows", () => {
  it("converts a row to cents and whole numbers", () => {
    const result = preview(`${HEADER}\n4792024011014,Anchor 400g,Dairy,"1,100.00","Rs 1,250.50",24\n`);
    expect(result.counts).toEqual({ ok: 1, error: 0, skip: 0 });
    expect(result.rows[0]).toMatchObject({ rowNumber: 2, status: "ok" });
    expect(productsToImport(result.rows)).toEqual([
      {
        barcode: "4792024011014",
        name: "Anchor 400g",
        category: "Dairy",
        costPrice: 110000,
        sellPrice: 125050,
        openingStock: 24,
        lowStockAt: 5,
      },
    ]);
  });

  it("accepts columns in any order, any case, and only the required ones", () => {
    const result = preview("Sell Price,NAME\n90,Biscuits\n");
    expect(productsToImport(result.rows)).toEqual([
      { barcode: null, name: "Biscuits", category: null, costPrice: 0, sellPrice: 9000, openingStock: 0, lowStockAt: 5 },
    ]);
  });

  it("reports columns it ignores", () => {
    expect(preview("name,sell_price,supplier\nSoap,10,ABC\n").ignoredColumns).toEqual(["supplier"]);
  });

  it("skips blank lines but keeps spreadsheet row numbers", () => {
    const result = preview("name,sell_price\nSoap,10\n,\n\nTea,20\n");
    expect(result.rows.map((r) => r.rowNumber)).toEqual([2, 5]);
  });

  it("lists new categories once, ignoring case and existing ones", () => {
    const result = preview("name,sell_price,category\nA,1,Dairy\nB,1,dairy\nC,1,Snacks\nD,1,drinks\n", {
      ...empty,
      categories: ["Drinks"],
    });
    expect(result.newCategories).toEqual(["Dairy", "Snacks"]);
  });
});

describe("buildImportPreview: row errors", () => {
  it("explains each problem in a row", () => {
    const result = preview(`${HEADER}\n12 34,,X,abc,,-2\n`);
    expect(result.rows[0].status).toBe("error");
    expect(result.rows[0].messages).toHaveLength(5);
  });

  it.each([
    ["Soap,12.345", /sell_price/],
    ["Soap,-5", /sell_price/],
    ["Soap,", /sell_price is empty/],
  ])("rejects %j", (row, message) => {
    const result = preview(`name,sell_price\n${row}\n`);
    expect(result.rows[0].status).toBe("error");
    expect(result.rows[0].messages.join(" ")).toMatch(message);
  });

  it("catches barcodes Excel turned into scientific notation", () => {
    const result = preview("barcode,name,sell_price\n4.79202E+12,Soap,10\n");
    expect(result.rows[0].messages.join(" ")).toMatch(/scientific/);
  });

  it("flags every row that repeats a barcode", () => {
    const result = preview("barcode,name,sell_price\n111,A,1\n222,B,1\n111,C,1\n");
    expect(result.rows.map((r) => r.status)).toEqual(["error", "ok", "error"]);
    expect(result.rows[0].messages[0]).toMatch(/rows 2, 4/);
  });

  it("flags repeated names only when there is no barcode", () => {
    const result = preview("barcode,name,sell_price\n,Soap,1\n,soap,1\n1,Tea,1\n2,Tea,1\n");
    expect(result.rows.map((r) => r.status)).toEqual(["error", "error", "ok", "ok"]);
  });

  it("does not create categories for rows with errors", () => {
    expect(preview("name,sell_price,category\nSoap,abc,Cleaning\n").newCategories).toEqual([]);
  });
});

describe("buildImportPreview: already in the shop", () => {
  it("skips existing barcodes, and existing names when there is no barcode", () => {
    const result = preview("barcode,name,sell_price\n111,Soap,1\n,Tea,1\n222,Tea,1\n", {
      barcodes: ["111"],
      productNames: ["TEA"],
      categories: [],
    });
    expect(result.rows.map((r) => r.status)).toEqual(["skip", "skip", "ok"]);
    expect(result.counts).toEqual({ ok: 1, error: 0, skip: 2 });
    expect(productsToImport(result.rows).map((p) => p.barcode)).toEqual(["222"]);
  });
});

import { useState, type KeyboardEvent } from "react";
import { Boxes, FileUp, Pencil, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorBox, touchInput } from "@/components/FormField";
import { CategoriesPanel } from "@/components/products/CategoriesPanel";
import { ImportProductsDialog } from "@/components/products/ImportProductsDialog";
import { ProductFormDialog } from "@/components/products/ProductFormDialog";
import { StockAdjustDialog } from "@/components/products/StockAdjustDialog";
import { useCategories, useCurrency, useProducts } from "@/hooks/useCatalog";
import type { CategoryFilter, Product } from "@/lib/catalog";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { can } from "@/lib/auth";
import { useCurrentUser } from "@/stores/authStore";

type Tab = "products" | "categories";

export default function ProductsPage() {
  const [tab, setTab] = useState<Tab>("products");
  // Cashiers can look products up and adjust stock, but not change products, prices or categories.
  const admin = can(useCurrentUser(), "editProducts");

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        <h1 className="text-2xl font-semibold">Products</h1>
        {admin && (
          <div role="tablist" className="flex rounded-lg border p-1">
            {(["products", "categories"] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn(
                  "h-10 rounded-md px-4 text-base font-medium capitalize",
                  tab === t ? "bg-primary text-primary-foreground" : "active:bg-muted",
                )}
              >
                {t}
              </button>
            ))}
          </div>
        )}
      </div>

      {tab === "products" || !admin ? <ProductList admin={admin} /> : <CategoriesPanel />}
    </div>
  );
}

function parseCategoryFilter(value: string): CategoryFilter {
  return value === "all" || value === "none" ? value : Number(value);
}

function ProductList({ admin }: { admin: boolean }) {
  const currency = useCurrency();
  const { data: categories = [] } = useCategories();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [includeInactive, setIncludeInactive] = useState(false);
  const { data: products = [], isLoading, error } = useProducts({ search, category, includeInactive });

  // `undefined` = closed, `null` = adding a new product.
  const [editing, setEditing] = useState<Product | null | undefined>(undefined);
  const [adjusting, setAdjusting] = useState<Product | null>(null);
  const [importing, setImporting] = useState(false);

  /** A scanned barcode ends with Enter: open the product if it is the only match. */
  function searchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && products.length === 1) {
      if (admin) setEditing(products[0]);
      else setAdjusting(products[0]);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-64 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search by name or barcode"
            placeholder="Search by name or scan a barcode"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={searchKeyDown}
            className={`${touchInput} pl-10`}
          />
        </div>

        <NativeSelect
          aria-label="Filter by category"
          value={String(category)}
          onChange={(e) => setCategory(parseCategoryFilter(e.target.value))}
          className="w-52 [&_select]:h-11 [&_select]:text-base"
        >
          <NativeSelectOption value="all">All categories</NativeSelectOption>
          <NativeSelectOption value="none">No category</NativeSelectOption>
          {categories.map((c) => (
            <NativeSelectOption key={c.id} value={String(c.id)}>
              {c.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>

        <label className="flex h-11 items-center gap-2 text-base">
          <input type="checkbox" className="size-5 accent-primary" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} />
          Show inactive
        </label>

        {admin && (
          <>
            <Button variant="outline" className="h-11 px-4 text-base" onClick={() => setImporting(true)}>
              <FileUp /> Import CSV
            </Button>
            <Button className="h-11 px-4 text-base" onClick={() => setEditing(null)}>
              <Plus /> Add product
            </Button>
          </>
        )}
      </div>

      {error && <ErrorBox>Could not load products: {String(error)}</ErrorBox>}

      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : products.length === 0 ? (
        <p className="py-10 text-center text-muted-foreground">
          {search || category !== "all" ? "No products match." : "No products yet. Add one, or import your product list from a CSV file."}
        </p>
      ) : (
        <div className="rounded-lg border">
          <Table className="text-base">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Barcode</TableHead>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Stock</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((p) => {
                const low = p.stock_qty <= p.low_stock_at;
                return (
                  <TableRow key={p.id} className={cn(p.is_active === 0 && "text-muted-foreground")}>
                    <TableCell className="font-medium whitespace-normal">
                      {p.name}
                      {p.is_active === 0 && (
                        <Badge variant="outline" className="ml-2">
                          Inactive
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-sm">{p.barcode ?? "—"}</TableCell>
                    <TableCell>{p.category_name ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(p.sell_price, currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {low && p.is_active === 1 && (
                        <Badge variant="destructive" className="mr-2">
                          Low
                        </Badge>
                      )}
                      {p.stock_qty}
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-2">
                        <Button variant="outline" className="h-10 px-3 text-sm" onClick={() => setAdjusting(p)}>
                          <Boxes /> Adjust stock
                        </Button>
                        {admin && (
                          <Button variant="outline" size="icon-lg" className="size-10" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                            <Pencil />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {products.length >= 500 && (
        <p className="text-sm text-muted-foreground">Showing the first 500 products. Search to narrow the list.</p>
      )}

      <ProductFormDialog
        open={admin && editing !== undefined}
        product={editing ?? null}
        onOpenChange={(open) => !open && setEditing(undefined)}
      />
      <ImportProductsDialog open={admin && importing} onOpenChange={setImporting} />
      <StockAdjustDialog product={adjusting} onOpenChange={(open) => !open && setAdjusting(null)} />
    </div>
  );
}

import { useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProductGrid } from "@/components/sales/ProductGrid";
import { CartPanel } from "@/components/sales/CartPanel";
import { DiscountDialog, type DiscountTarget } from "@/components/sales/DiscountDialog";
import { useCurrency, useTaxRate } from "@/hooks/useCatalog";
import type { CategoryFilter, Product } from "@/lib/catalog";
import { useCartStore } from "@/stores/cartStore";

export default function SalesPage() {
  const currency = useCurrency();
  const taxRateBp = useTaxRate();
  const { cart, add, clear } = useCartStore();

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [discount, setDiscount] = useState<DiscountTarget | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  function pick(product: Product) {
    add(product);
  }

  return (
    <div className="-m-5 grid h-[calc(100%+2.5rem)] grid-cols-[minmax(0,1fr)_25rem] gap-3 p-3">
      <section aria-label="Products" className="flex min-h-0 flex-col gap-3">
        <div className="relative shrink-0">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            type="search"
            aria-label="Search products"
            placeholder="Search products or scan a barcode"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-12 pr-12 pl-10 text-lg md:text-lg"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear search"
              className="absolute top-1/2 right-1 flex size-10 -translate-y-1/2 items-center justify-center rounded-md active:bg-muted"
              onClick={() => {
                setSearch("");
                searchRef.current?.focus();
              }}
            >
              <X className="size-5" />
            </button>
          )}
        </div>
        <ProductGrid search={search} category={category} onCategoryChange={setCategory} onPick={pick} />
      </section>

      <CartPanel
        currency={currency}
        taxRateBp={taxRateBp}
        onDiscount={setDiscount}
        onPay={() => {}}
        actions={
          <Button variant="outline" className="col-start-3 h-12 text-base" disabled={cart.lines.length === 0} onClick={clear}>
            Clear
          </Button>
        }
      />

      <DiscountDialog target={discount} currency={currency} onClose={() => setDiscount(null)} />
    </div>
  );
}

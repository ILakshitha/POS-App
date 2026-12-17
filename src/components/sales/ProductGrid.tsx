import { useCategories, useCurrency, useProducts } from "@/hooks/useCatalog";
import type { CategoryFilter, Product } from "@/lib/catalog";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

/** Touch tiles for the products matching the search and category. */
export function ProductGrid({
  search,
  category,
  onCategoryChange,
  onPick,
}: {
  search: string;
  category: CategoryFilter;
  onCategoryChange: (category: CategoryFilter) => void;
  onPick: (product: Product) => void;
}) {
  const currency = useCurrency();
  const { data: categories = [] } = useCategories();
  const { data: products = [], isLoading, error } = useProducts({ search, category, includeInactive: false });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 gap-2 overflow-x-auto pb-1">
        <Chip active={category === "all"} onClick={() => onCategoryChange("all")}>
          All
        </Chip>
        {categories
          .filter((c) => c.product_count > 0)
          .map((c) => (
            <Chip key={c.id} active={category === c.id} onClick={() => onCategoryChange(c.id)}>
              {c.name}
            </Chip>
          ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <p className="text-destructive">Could not load products: {String(error)}</p>
        ) : isLoading ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : products.length === 0 ? (
          <p className="py-10 text-center text-muted-foreground">
            {search ? `No product matches “${search}”.` : "No products yet. Add them on the Products page."}
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2">
            {products.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onPick(p)}
                className="flex h-24 flex-col justify-between rounded-lg border bg-card p-2.5 text-left select-none active:scale-[0.98] active:bg-muted"
              >
                <span className="line-clamp-2 text-sm leading-snug font-medium">{p.name}</span>
                <span className="flex items-end justify-between gap-1">
                  <span className="text-base font-semibold tabular-nums">{formatMoney(p.sell_price, currency)}</span>
                  <span
                    className={cn(
                      "text-xs tabular-nums",
                      p.stock_qty <= 0 ? "text-destructive" : p.stock_qty <= p.low_stock_at ? "text-amber-700" : "text-muted-foreground",
                    )}
                  >
                    {p.stock_qty}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "h-10 shrink-0 rounded-full border px-4 text-sm font-medium whitespace-nowrap",
        active ? "border-primary bg-primary text-primary-foreground" : "bg-background active:bg-muted",
      )}
    >
      {children}
    </button>
  );
}

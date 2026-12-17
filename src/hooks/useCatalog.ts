import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as catalog from "@/lib/catalog";
import type { ProductQuery } from "@/lib/catalog";
import type { NewProductInput, ProductInput } from "@/lib/productForm";
import type { ImportProduct } from "@/lib/productImport";
import type { MovementReason } from "@/lib/stock";
import { DEFAULT_CURRENCY } from "@/lib/money";

const keys = {
  categories: ["categories"] as const,
  products: ["products"] as const,
  setting: (key: string) => ["settings", key] as const,
};

export function useCategories() {
  return useQuery({ queryKey: keys.categories, queryFn: catalog.listCategories });
}

export function useProducts(query: ProductQuery) {
  return useQuery({
    queryKey: [...keys.products, query],
    queryFn: () => catalog.listProducts(query),
    placeholderData: (previous) => previous,
  });
}

export function useCurrency(): string {
  const { data } = useQuery({
    queryKey: keys.setting("currency"),
    queryFn: () => catalog.getSetting("currency"),
  });
  return data || DEFAULT_CURRENCY;
}

/** Tax rate in basis points (1800 = 18%), from settings. 0 when not set. */
export function useTaxRate(): number {
  const { data } = useQuery({
    queryKey: keys.setting("tax_rate_bp"),
    queryFn: () => catalog.getSetting("tax_rate_bp"),
  });
  const rate = Number(data ?? 0);
  return Number.isSafeInteger(rate) && rate >= 0 ? rate : 0;
}

/** Product counts live on categories and category names on products, so refresh both. */
function useInvalidateCatalog() {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: keys.categories }),
      client.invalidateQueries({ queryKey: keys.products }),
    ]);
}

export function useSaveCategory() {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: ({ id, name }: { id?: number; name: string }) =>
      id === undefined ? catalog.createCategory(name) : catalog.renameCategory(id, name),
    onSuccess: invalidate,
  });
}

export function useDeleteCategory() {
  const invalidate = useInvalidateCatalog();
  return useMutation({ mutationFn: catalog.deleteCategory, onSuccess: invalidate });
}

export function useCreateProduct() {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: (product: NewProductInput) => catalog.createProduct(product),
    onSuccess: invalidate,
  });
}

export function useUpdateProduct() {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: ({ id, product, active }: { id: number; product: ProductInput; active: boolean }) =>
      catalog.updateProduct(id, product, active),
    onSuccess: invalidate,
  });
}

export function useImportProducts() {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: (products: ImportProduct[]) => catalog.importProducts(products),
    onSuccess: invalidate,
  });
}

export function useAdjustStock() {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: (a: { productId: number; changeQty: number; reason: MovementReason; note: string }) =>
      catalog.adjustStock(a.productId, a.changeQty, a.reason, a.note),
    onSuccess: invalidate,
  });
}

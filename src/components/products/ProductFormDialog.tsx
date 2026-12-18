import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorBox, FormField, touchInput, touchSelect } from "@/components/FormField";
import { useCategories, useCreateProduct, useCurrency, useUpdateProduct } from "@/hooks/useCatalog";
import { listSuppliers, type Product } from "@/lib/catalog";
import { formatAmount, parseMoney } from "@/lib/money";
import {
  EMPTY_PRODUCT_FORM,
  friendlyDbError,
  productToFormValues,
  validateNewProduct,
  validateProduct,
  type FieldErrors,
  type ProductFormValues,
} from "@/lib/productForm";

/** `product` null means "add a new product". */
export function ProductFormDialog({
  open,
  product,
  onOpenChange,
}: {
  open: boolean;
  product: Product | null;
  onOpenChange: (open: boolean) => void;
}) {
  const isNew = product === null;
  const currency = useCurrency();
  const { data: categories = [] } = useCategories();
  const { data: suppliers = [] } = useQuery({ queryKey: ["suppliers"], queryFn: listSuppliers, enabled: open, staleTime: 0 });
  const create = useCreateProduct();
  const update = useUpdateProduct();
  const saving = create.isPending || update.isPending;

  const [values, setValues] = useState<ProductFormValues>(EMPTY_PRODUCT_FORM);
  const [active, setActive] = useState(true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValues(product ? productToFormValues(product) : EMPTY_PRODUCT_FORM);
    setActive(product ? product.is_active === 1 : true);
    setErrors({});
    setSaveError(null);
  }, [open, product]);

  const set = (field: keyof ProductFormValues) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [field]: e.target.value }));

  /** Shows a valid amount the standard way, e.g. "1250" becomes "1,250.00". */
  const tidyMoney = (field: "costPrice" | "sellPrice") => () => {
    const cents = parseMoney(values[field]);
    if (cents !== null && cents >= 0) setValues((v) => ({ ...v, [field]: formatAmount(cents) }));
  };

  /** A barcode scanner types the code and presses Enter: move on instead of saving. */
  function barcodeKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      nameRef.current?.focus();
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    try {
      if (isNew) {
        const result = validateNewProduct(values);
        if (!result.ok) return setErrors(result.errors);
        setErrors({});
        await create.mutateAsync(result.value);
      } else {
        const result = validateProduct(values);
        if (!result.ok) return setErrors(result.errors);
        setErrors({});
        await update.mutateAsync({ id: product.id, product: result.value, active });
      }
      onOpenChange(false);
    } catch (err) {
      setSaveError(friendlyDbError(err));
    }
  }

  const invalid = (field: keyof ProductFormValues) => ({
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? `pf-${field}-error` : undefined,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-lg">{isNew ? "Add product" : "Edit product"}</DialogTitle>
          <DialogDescription>
            Prices are in {currency}.{isNew ? "" : " To change stock, use Adjust stock in the list."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} noValidate className="grid grid-cols-2 gap-4">
          <FormField id="pf-barcode" label="Barcode" hint="Scan it, or leave empty" error={errors.barcode} className="col-span-2">
            <Input
              id="pf-barcode"
              autoFocus={isNew}
              value={values.barcode}
              onChange={set("barcode")}
              onKeyDown={barcodeKeyDown}
              className={touchInput}
              autoComplete="off"
              {...invalid("barcode")}
            />
          </FormField>

          <FormField id="pf-name" label="Name" error={errors.name} className="col-span-2">
            <Input
              id="pf-name"
              ref={nameRef}
              autoFocus={!isNew}
              value={values.name}
              onChange={set("name")}
              className={touchInput}
              autoComplete="off"
              {...invalid("name")}
            />
          </FormField>

          <FormField id="pf-categoryId" label="Category" error={errors.categoryId}>
            <NativeSelect id="pf-categoryId" value={values.categoryId} onChange={set("categoryId")} className={touchSelect}>
              <NativeSelectOption value="">No category</NativeSelectOption>
              {categories.map((c) => (
                <NativeSelectOption key={c.id} value={String(c.id)}>
                  {c.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>

          <FormField id="pf-supplier" label="Supplier" hint="Groups the reorder list" error={errors.supplier}>
            <Input
              id="pf-supplier"
              list="pf-supplier-list"
              value={values.supplier}
              onChange={set("supplier")}
              className={touchInput}
              autoComplete="off"
              {...invalid("supplier")}
            />
            <datalist id="pf-supplier-list">
              {suppliers.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </FormField>

          <FormField id="pf-costPrice" label={`Cost (${currency})`} hint="What the shop pays" error={errors.costPrice}>
            <Input
              id="pf-costPrice"
              inputMode="decimal"
              placeholder="0.00"
              value={values.costPrice}
              onChange={set("costPrice")}
              onBlur={tidyMoney("costPrice")}
              className={`${touchInput} text-right tabular-nums`}
              {...invalid("costPrice")}
            />
          </FormField>

          <FormField id="pf-sellPrice" label={`Selling price (${currency})`} error={errors.sellPrice}>
            <Input
              id="pf-sellPrice"
              inputMode="decimal"
              placeholder="0.00"
              value={values.sellPrice}
              onChange={set("sellPrice")}
              onBlur={tidyMoney("sellPrice")}
              className={`${touchInput} text-right tabular-nums`}
              {...invalid("sellPrice")}
            />
          </FormField>

          {isNew ? (
            <FormField id="pf-openingStock" label="Opening stock" hint="How many are on the shelf now" error={errors.openingStock}>
              <Input
                id="pf-openingStock"
                inputMode="numeric"
                value={values.openingStock}
                onChange={set("openingStock")}
                className={`${touchInput} text-right tabular-nums`}
                {...invalid("openingStock")}
              />
            </FormField>
          ) : (
            <FormField id="pf-openingStock" label="Stock" hint="Change it with Adjust stock">
              <Input id="pf-openingStock" readOnly disabled value={String(product.stock_qty)} className={`${touchInput} text-right tabular-nums`} />
            </FormField>
          )}

          <FormField id="pf-lowStockAt" label="Low-stock alert at" hint="Warn when stock falls to this" error={errors.lowStockAt}>
            <Input
              id="pf-lowStockAt"
              inputMode="numeric"
              value={values.lowStockAt}
              onChange={set("lowStockAt")}
              className={`${touchInput} text-right tabular-nums`}
              {...invalid("lowStockAt")}
            />
          </FormField>

          {!isNew && (
            <label className="col-span-2 flex min-h-11 items-center gap-3 text-base">
              <input type="checkbox" className="size-5 accent-primary" checked={active} onChange={(e) => setActive(e.target.checked)} />
              <span>
                Active
                <span className="block text-xs text-muted-foreground">
                  Untick to hide a product you no longer sell. Old receipts keep it.
                </span>
              </span>
            </label>
          )}

          {saveError && (
            <div className="col-span-2">
              <ErrorBox>{saveError}</ErrorBox>
            </div>
          )}

          <DialogFooter className="col-span-2">
            <Button type="button" variant="outline" className="h-11 px-5 text-base" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 px-5 text-base" disabled={saving}>
              {saving ? "Saving…" : isNew ? "Add product" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

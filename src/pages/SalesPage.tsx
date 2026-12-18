import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Printer, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProductGrid } from "@/components/sales/ProductGrid";
import { CartPanel } from "@/components/sales/CartPanel";
import { DiscountDialog, type DiscountTarget } from "@/components/sales/DiscountDialog";
import { PaymentDialog } from "@/components/sales/PaymentDialog";
import { SaleCompleteDialog } from "@/components/sales/SaleCompleteDialog";
import { HoldDialog, RecallDialog } from "@/components/sales/HeldBillsDialogs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useCurrency, useProducts, useTaxRate } from "@/hooks/useCatalog";
import { useSettings } from "@/hooks/useSettings";
import { getLastSaleId, printReceipt } from "@/lib/printing";
import { useBarcodeScanner } from "@/hooks/useBarcodeScanner";
import { findProductByBarcode, type CategoryFilter, type Product } from "@/lib/catalog";
import { cartTotals, refreshCart, type Payment } from "@/lib/cart";
import { activeProductsById, defaultHoldLabel, deleteHeldBill, holdBill, listHeldBills, takeHeldBill } from "@/lib/heldBills";
import { beepError, beepOk } from "@/lib/beep";
import { completeSale, type SaleResult } from "@/lib/sales";
import { useCurrentShift } from "@/hooks/useShift";
import { useCurrentUser } from "@/stores/authStore";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { useCartStore } from "@/stores/cartStore";

type Notice = { tone: "ok" | "error"; text: string } | null;
type PrintState = { status: "idle" | "printing" | "done" | "error"; message?: string; printed: boolean };

export default function SalesPage() {
  const currency = useCurrency();
  const taxRateBp = useTaxRate();
  const queryClient = useQueryClient();
  const { cart, add, clear, replace } = useCartStore();
  const totals = cartTotals(cart, taxRateBp);

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const { data: matches = [] } = useProducts({ search, category, includeInactive: false });
  const searchRef = useRef<HTMLInputElement>(null);

  const [discount, setDiscount] = useState<DiscountTarget | null>(null);
  const [paying, setPaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [completed, setCompleted] = useState<SaleResult | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [holding, setHolding] = useState(false);
  const [recalling, setRecalling] = useState(false);
  const [recallError, setRecallError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [print, setPrint] = useState<PrintState>({ status: "idle", printed: false });
  const { data: settings } = useSettings();
  const user = useCurrentUser();
  const { data: shift, isLoading: shiftLoading } = useCurrentShift();
  const noShift = !shiftLoading && !shift;
  const autoPrint = settings?.auto_print !== "0";
  const { data: heldBills = [] } = useQuery({ queryKey: ["heldBills"], queryFn: listHeldBills });

  const dialogOpen = discount !== null || paying || completed !== null || holding || recalling || confirmClear;

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  function addToCart(product: Product) {
    try {
      add(product);
      setNotice({ tone: "ok", text: `Added ${product.name}` });
    } catch (err) {
      setNotice({ tone: "error", text: String(err) });
    }
  }

  async function addByBarcode(code: string): Promise<boolean> {
    const product = await findProductByBarcode(code);
    if (!product) {
      beepError();
      setNotice({ tone: "error", text: `No product has barcode ${code}` });
      return false;
    }
    beepOk();
    addToCart(product);
    return true;
  }

  useBarcodeScanner((code) => {
    // The scanner typed the code into the search box if it had focus: take it out again.
    setSearch((s) => (s.endsWith(code) ? s.slice(0, -code.length) : s));
    void addByBarcode(code);
  }, !dialogOpen);

  /** Enter in the search box: an exact barcode, or the only product shown. */
  async function searchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || search.trim() === "") return;
    e.preventDefault();
    const exact = matches.find((p) => p.barcode === search.trim());
    if (exact || matches.length === 1) {
      beepOk();
      addToCart(exact ?? matches[0]);
      setSearch("");
    } else if (matches.length === 0 && (await addByBarcode(search))) {
      setSearch("");
    }
  }

  function openPayment() {
    if (cart.lines.length === 0) return;
    if (noShift) return setNotice({ tone: "error", text: "Open a shift before taking payment." });
    setSaveError(null);
    setPaying(true);
  }

  async function finishSale(payments: Payment[], customerId: number | null) {
    setSaving(true);
    setSaveError(null);
    try {
      // The user and shift are taken from the Rust session, not sent from here.
      const result = await completeSale({
        cart,
        payments,
        expectedTotal: totals.grandTotal,
        customerId,
      });
      clear();
      setPaying(false);
      setCompleted(result);
      setPrint({ status: "idle", printed: false });
      void queryClient.invalidateQueries({ queryKey: ["products"] });
      if (customerId !== null) void queryClient.invalidateQueries({ queryKey: ["customers"] });
      if (autoPrint) void printSale(result.saleId, false);
    } catch (err) {
      setSaveError(String(err));
    } finally {
      setSaving(false);
    }
  }

  /** Prints a receipt. Errors are shown, never thrown: the sale is already saved. */
  async function printSale(saleId: number, reprint: boolean) {
    setPrint((p) => ({ ...p, status: "printing" }));
    try {
      await printReceipt(saleId, reprint);
      setPrint({ status: "done", printed: true });
    } catch (err) {
      setPrint((p) => ({ ...p, status: "error", message: String(err) }));
    }
  }

  async function reprintLast() {
    const id = await getLastSaleId();
    if (id === null) return setNotice({ tone: "error", text: "There is no sale to reprint yet." });
    try {
      await printReceipt(id, true);
      setNotice({ tone: "ok", text: "Last receipt reprinted" });
    } catch (err) {
      setNotice({ tone: "error", text: String(err) });
    }
  }

  async function putOnHold(label: string) {
    try {
      await holdBill({
        cart,
        label,
        itemCount: totals.itemCount,
        total: totals.grandTotal,
        userId: user.id,
      });
      clear();
      setNotice({ tone: "ok", text: "Bill put on hold" });
    } catch (err) {
      setNotice({ tone: "error", text: `Could not hold the bill: ${String(err)}` });
    } finally {
      setHolding(false);
      void queryClient.invalidateQueries({ queryKey: ["heldBills"] });
    }
  }

  async function recall(id: number) {
    setRecallError(null);
    try {
      // Never lose the bill on screen: hold it first.
      if (cart.lines.length > 0) {
        await holdBill({
          cart,
          label: defaultHoldLabel(),
          itemCount: totals.itemCount,
          total: totals.grandTotal,
          userId: user.id,
        });
      }
      const held = await takeHeldBill(id);
      const latest = await activeProductsById(held.lines.map((l) => l.productId));
      const { cart: fresh, changes } = refreshCart(held, latest, currency);
      replace(fresh);
      setRecalling(false);
      setNotice(changes.length ? { tone: "error", text: changes.join(" ") } : { tone: "ok", text: "Bill recalled" });
    } catch (err) {
      setRecallError(String(err));
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["heldBills"] });
    }
  }

  async function removeHeld(id: number) {
    try {
      await deleteHeldBill(id);
    } catch (err) {
      setRecallError(String(err));
    }
    void queryClient.invalidateQueries({ queryKey: ["heldBills"] });
  }

  // Keyboard shortcuts: F2 search, F12 pay, Esc clear search, then the bill.
  useEffect(() => {
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (dialogOpen) return; // open dialogs handle their own keys, Esc closes them
      if (e.key === "F2") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === "F12") {
        e.preventDefault();
        openPayment();
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (search !== "") setSearch("");
        else if (cart.lines.length > 0) setConfirmClear(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  function newSale() {
    setCompleted(null);
    setSearch("");
    setTimeout(() => searchRef.current?.focus(), 0);
  }

  return (
    <div className="-m-5 grid h-[calc(100%+2.5rem)] grid-cols-[minmax(0,1fr)_25rem] gap-3 p-3">
      <section aria-label="Products" className="flex min-h-0 flex-col gap-3">
        {noShift && (
          <div role="alert" className="flex shrink-0 items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-amber-900">
            <span className="flex-1">No shift is open. Open one before taking payment.</span>
            <Button asChild className="h-10 px-4 text-base">
              <Link to="/shift">Open shift</Link>
            </Button>
          </div>
        )}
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
            onKeyDown={searchKeyDown}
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
        <ProductGrid search={search} category={category} onCategoryChange={setCategory} onPick={addToCart} />
        <p
          role="status"
          className={cn(
            "h-6 shrink-0 text-sm font-medium transition-opacity",
            notice ? "opacity-100" : "opacity-0",
            notice?.tone === "error" ? "text-destructive" : "text-green-700",
          )}
        >
          {notice?.text}
        </p>
      </section>

      <CartPanel
        currency={currency}
        taxRateBp={taxRateBp}
        onDiscount={setDiscount}
        onPay={openPayment}
        headerAction={
          <Button variant="ghost" className="h-9 px-2 text-sm" onClick={reprintLast}>
            <Printer /> Reprint last
          </Button>
        }
        actions={
          <>
            <Button variant="outline" className="h-12 text-base" disabled={cart.lines.length === 0} onClick={() => setHolding(true)}>
              Hold
            </Button>
            <Button
              variant="outline"
              className="h-12 text-base"
              disabled={heldBills.length === 0}
              onClick={() => {
                setRecallError(null);
                setRecalling(true);
              }}
            >
              Recall{heldBills.length > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{heldBills.length}</span>}
            </Button>
            <Button variant="outline" className="h-12 text-base" disabled={cart.lines.length === 0} onClick={() => setConfirmClear(true)}>
              Clear <kbd className="text-xs font-normal text-muted-foreground">Esc</kbd>
            </Button>
          </>
        }
      />

      <DiscountDialog target={discount} currency={currency} onClose={() => setDiscount(null)} />
      <PaymentDialog
        open={paying}
        total={totals.grandTotal}
        currency={currency}
        saving={saving}
        error={saveError}
        onCancel={() => setPaying(false)}
        onComplete={finishSale}
      />
      <SaleCompleteDialog
        result={completed}
        currency={currency}
        onNewSale={newSale}
        extraActions={
          completed && (
            <>
              {print.status === "error" && (
                <p role="alert" className="rounded-lg bg-destructive/10 p-2 text-left text-sm text-destructive">
                  Receipt not printed: {print.message}
                </p>
              )}
              <Button
                variant="outline"
                className="h-12 text-base"
                disabled={print.status === "printing"}
                onClick={() => printSale(completed.saleId, print.printed)}
              >
                <Printer />
                {print.status === "printing" ? "Printing…" : print.printed ? "Print again" : "Print receipt"}
              </Button>
            </>
          )
        }
      />
      <HoldDialog open={holding} onCancel={() => setHolding(false)} onHold={putOnHold} />
      <RecallDialog
        open={recalling}
        bills={heldBills}
        currency={currency}
        cartHasItems={cart.lines.length > 0}
        error={recallError}
        onCancel={() => setRecalling(false)}
        onRecall={recall}
        onDelete={removeHeld}
      />
      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear this bill?</AlertDialogTitle>
            <AlertDialogDescription>
              All {totals.itemCount} {totals.itemCount === 1 ? "item" : "items"} will be removed. To keep it for later, use Hold instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-12 px-5 text-base">Keep bill</AlertDialogCancel>
            <AlertDialogAction
              autoFocus
              variant="destructive"
              className="h-12 px-5 text-base"
              onClick={() => {
                clear();
                searchRef.current?.focus();
              }}
            >
              Clear bill
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

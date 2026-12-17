import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleMinus, FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorBox } from "@/components/FormField";
import { useCurrency, useImportProducts } from "@/hooks/useCatalog";
import { getExistingCatalog } from "@/lib/catalog";
import { formatMoney } from "@/lib/money";
import {
  IMPORT_COLUMNS,
  buildImportPreview,
  productsToImport,
  type ImportPreview,
  type ImportRow,
} from "@/lib/productImport";
import { cn } from "@/lib/utils";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS_SHOWN = 300;

type Filter = "all" | ImportRow["status"];
type Loaded = Extract<ImportPreview, { ok: true }> & { fileName: string };

export function ImportProductsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const currency = useCurrency();
  const save = useImportProducts();
  const fileInput = useRef<HTMLInputElement>(null);

  const [preview, setPreview] = useState<Loaded | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [error, setError] = useState<string | null>(null);
  const [imported, setImported] = useState<number | null>(null);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setError(null);
    setImported(null);
    setFilter("all");
    save.reset();
  }, [open]); // reset only when the dialog opens

  async function chooseFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow choosing the same file again after fixing it
    if (!file) return;
    setError(null);
    setPreview(null);
    if (file.size > MAX_FILE_BYTES) return setError("This file is larger than 5 MB. Split it into smaller files.");

    setReading(true);
    try {
      const [text, existing] = await Promise.all([file.text(), getExistingCatalog()]);
      const result = buildImportPreview(text, existing);
      if (!result.ok) return setError(result.error);
      setPreview({ ...result, fileName: file.name });
      setFilter(result.counts.error > 0 ? "error" : "all");
    } catch (err) {
      setError(`Could not read the file: ${String(err)}`);
    } finally {
      setReading(false);
    }
  }

  async function runImport() {
    if (!preview) return;
    setError(null);
    try {
      setImported(await save.mutateAsync(productsToImport(preview.rows)));
    } catch (err) {
      setError(String(err));
    }
  }

  const shown = preview ? preview.rows.filter((r) => filter === "all" || r.status === filter) : [];

  return (
    <Dialog open={open} onOpenChange={(next) => !save.isPending && onOpenChange(next)}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle className="text-lg">Import products from CSV</DialogTitle>
          <DialogDescription>
            Nothing is saved until you check the preview and press Import.
          </DialogDescription>
        </DialogHeader>

        <input ref={fileInput} type="file" accept=".csv,text/csv" className="hidden" onChange={chooseFile} />

        {imported !== null ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <CircleCheck className="size-12 text-green-700" />
            <p className="text-lg font-medium">
              Imported {imported} {imported === 1 ? "product" : "products"}.
            </p>
            {preview && preview.counts.error > 0 && (
              <p className="max-w-md text-muted-foreground">
                {preview.counts.error} {preview.counts.error === 1 ? "row was" : "rows were"} not imported. Fix them in
                the file and import it again: products already imported will be skipped.
              </p>
            )}
          </div>
        ) : !preview ? (
          <div className="space-y-4">
            <div className="rounded-lg bg-muted p-4 text-sm">
              <p className="mb-2">The first row must name the columns. Only name and sell_price are required.</p>
              <pre className="overflow-x-auto rounded bg-background p-3 font-mono text-xs">
                {IMPORT_COLUMNS.join(",")}
                {"\n"}4792024011014,Anchor Milk Powder 400g,Dairy,1100.00,1250.00,24
                {"\n"},Loose Sugar 1kg,Groceries,230,260,50
              </pre>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                <li>Prices are in {currency}, like 1250 or 1,250.00. stock_qty is a whole number.</li>
                <li>New categories are created. Products already in the shop are skipped.</li>
                <li>In Excel, format the barcode column as Text so long barcodes are not changed.</li>
              </ul>
            </div>
            <Button className="h-12 w-full text-base" onClick={() => fileInput.current?.click()} disabled={reading}>
              <FileUp /> {reading ? "Reading…" : "Choose CSV file"}
            </Button>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="mr-2 font-medium">{preview.fileName}</span>
              <FilterButton active={filter === "all"} onClick={() => setFilter("all")}>
                All {preview.rows.length}
              </FilterButton>
              <FilterButton active={filter === "ok"} onClick={() => setFilter("ok")}>
                <CircleCheck className="size-4 text-green-700" /> Ready {preview.counts.ok}
              </FilterButton>
              <FilterButton active={filter === "error"} onClick={() => setFilter("error")}>
                <CircleAlert className="size-4 text-destructive" /> Errors {preview.counts.error}
              </FilterButton>
              <FilterButton active={filter === "skip"} onClick={() => setFilter("skip")}>
                <CircleMinus className="size-4 text-muted-foreground" /> Already in shop {preview.counts.skip}
              </FilterButton>
              <Button variant="outline" className="ml-auto h-10 text-sm" onClick={() => fileInput.current?.click()}>
                Choose another file
              </Button>
            </div>

            {preview.newCategories.length > 0 && (
              <p className="text-sm">
                New categories:{" "}
                {preview.newCategories.map((c) => (
                  <Badge key={c} variant="secondary" className="mr-1">
                    {c}
                  </Badge>
                ))}
              </p>
            )}
            {preview.ignoredColumns.length > 0 && (
              <p className="text-sm text-muted-foreground">Ignored columns: {preview.ignoredColumns.join(", ")}</p>
            )}

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border">
              {shown.length === 0 ? (
                <p className="p-6 text-center text-muted-foreground">No rows here.</p>
              ) : (
                <Table>
                  <TableHeader className="sticky top-0 bg-background">
                    <TableRow>
                      <TableHead className="w-14">Row</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Barcode</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Cost</TableHead>
                      <TableHead className="text-right">Price</TableHead>
                      <TableHead className="text-right">Stock</TableHead>
                      <TableHead>Check</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.slice(0, MAX_ROWS_SHOWN).map((row) => (
                      <PreviewRow key={row.rowNumber} row={row} currency={currency} />
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
            {shown.length > MAX_ROWS_SHOWN && (
              <p className="text-sm text-muted-foreground">
                Showing the first {MAX_ROWS_SHOWN} of {shown.length} rows. All {preview.counts.ok} ready rows will be imported.
              </p>
            )}
          </div>
        )}

        {error && <ErrorBox>{error}</ErrorBox>}

        <DialogFooter>
          {imported !== null ? (
            <Button className="h-11 px-5 text-base" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          ) : (
            <>
              <Button variant="outline" className="h-11 px-5 text-base" disabled={save.isPending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              {preview && (
                <Button className="h-11 px-5 text-base" disabled={preview.counts.ok === 0 || save.isPending} onClick={runImport}>
                  {save.isPending
                    ? "Importing…"
                    : `Import ${preview.counts.ok} ${preview.counts.ok === 1 ? "product" : "products"}`}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
        {preview && imported === null && preview.counts.error > 0 && preview.counts.ok > 0 && (
          <p className="-mt-2 text-right text-sm text-muted-foreground">
            Rows with errors are not imported.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function FilterButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex h-10 items-center gap-1.5 rounded-lg border px-3 font-medium",
        active ? "border-primary bg-primary text-primary-foreground [&_svg]:text-current" : "active:bg-muted",
      )}
    >
      {children}
    </button>
  );
}

function PreviewRow({ row, currency }: { row: ImportRow; currency: string }) {
  const p = row.product;
  const money = (cents: number | undefined, raw: string) => (cents === undefined ? raw : formatMoney(cents, currency));
  return (
    <TableRow className={cn(row.status === "error" && "bg-destructive/5", row.status === "skip" && "text-muted-foreground")}>
      <TableCell className="tabular-nums">{row.rowNumber}</TableCell>
      <TableCell className="whitespace-normal">{row.raw.name || "—"}</TableCell>
      <TableCell className="font-mono text-xs">{row.raw.barcode || "—"}</TableCell>
      <TableCell>{row.raw.category || "—"}</TableCell>
      <TableCell className="text-right tabular-nums">{money(p?.costPrice, row.raw.cost_price)}</TableCell>
      <TableCell className="text-right tabular-nums">{money(p?.sellPrice, row.raw.sell_price)}</TableCell>
      <TableCell className="text-right tabular-nums">{p ? p.openingStock : row.raw.stock_qty}</TableCell>
      <TableCell className="whitespace-normal">
        {row.status === "ok" ? (
          <span className="flex items-center gap-1 text-green-700">
            <CircleCheck className="size-4" /> Ready
          </span>
        ) : (
          <ul className={cn("space-y-0.5 text-sm", row.status === "error" && "text-destructive")}>
            {row.messages.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        )}
      </TableCell>
    </TableRow>
  );
}

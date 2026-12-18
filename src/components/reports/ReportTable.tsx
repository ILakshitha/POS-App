import type { ReactNode } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableFooter, TableHeader } from "@/components/ui/table";
import { ErrorBox } from "@/components/FormField";
import { cn } from "@/lib/utils";

export function Card({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "warn" }) {
  return (
    <div className={cn("rounded-xl border p-4", tone === "warn" && "border-amber-300 bg-amber-50")}>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="truncate text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function ReportTable({
  head,
  children,
  foot,
  empty,
  onExport,
  loading,
  error,
  emptyText = "Nothing to show for these dates.",
  toolbar,
}: {
  head: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  empty: boolean;
  onExport: () => void;
  loading: boolean;
  error: unknown;
  emptyText?: string;
  /** Controls shown left of Export CSV. */
  toolbar?: ReactNode;
}) {
  if (error) return <ErrorBox>Could not load the report: {String(error)}</ErrorBox>;
  if (loading) return <p className="text-muted-foreground">Loading…</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {toolbar}
        <Button variant="outline" className="ml-auto h-10 px-4 text-sm" onClick={onExport} disabled={empty}>
          <Download /> Export CSV
        </Button>
      </div>
      {empty ? (
        <p className="py-10 text-center text-muted-foreground">{emptyText}</p>
      ) : (
        <div className="rounded-lg border">
          <Table className="text-base">
            <TableHeader>{head}</TableHeader>
            <TableBody>{children}</TableBody>
            {foot && <TableFooter>{foot}</TableFooter>}
          </Table>
        </div>
      )}
    </div>
  );
}

export const R = "text-right tabular-nums";

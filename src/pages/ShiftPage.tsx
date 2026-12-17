import { useCallback, useEffect, useRef, useState } from "react";
import { Lock, Printer, Unlock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorBox } from "@/components/FormField";
import { NumPad } from "@/components/NumPad";
import { ZReportView } from "@/components/shift/ZReportView";
import { useCurrency } from "@/hooks/useCatalog";
import { useClosedShifts, useCloseShift, useCurrentShift, useOpenShift } from "@/hooks/useShift";
import { can } from "@/lib/auth";
import { formatMoney } from "@/lib/money";
import { canCloseShift, cashCheck, getShiftSummary, parseCashAmount, printZReport, shortDateTime, type ShiftSummary } from "@/lib/shift";
import { useCurrentUser } from "@/stores/authStore";
import { cn } from "@/lib/utils";

type PrintState = { tone: "ok" | "error"; text: string } | null;

export default function ShiftPage() {
  const { data: shift, isLoading, error } = useCurrentShift();
  const [closed, setClosed] = useState<ShiftSummary | null>(null);

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Shift</h1>
      {error && <ErrorBox>Could not load the shift: {String(error)}</ErrorBox>}
      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : closed ? (
        <ClosedResult z={closed} onDone={() => setClosed(null)} />
      ) : shift ? (
        <CloseShiftForm openedBy={shift.openedBy} openedAt={shift.openedAt} openerId={shift.userId} onClosed={setClosed} />
      ) : (
        <OpenShiftForm />
      )}
      {!closed && <PastShifts />}
    </div>
  );
}

function CashPad({
  label,
  value,
  onChange,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
}) {
  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium">
        {label}
        <Input
          inputMode="decimal"
          placeholder="0.00"
          autoFocus
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid || undefined}
          className="mt-1 h-14 text-right text-2xl tabular-nums md:text-2xl"
        />
      </label>
      <NumPad value={value} onChange={onChange} />
    </div>
  );
}

function OpenShiftForm() {
  const currency = useCurrency();
  const open = useOpenShift();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const cents = parseCashAmount(text, true);

  async function submit() {
    if (cents === null) return setError("Enter the cash in the drawer, such as 5000.");
    setError(null);
    try {
      await open.mutateAsync(cents);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)_20rem] gap-6 rounded-xl border p-6">
      <div className="space-y-3">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <Unlock className="size-5" /> Open a shift
        </h2>
        <p className="text-muted-foreground">
          Count the cash in the drawer before you start selling. Sales can only be made while a shift is open.
        </p>
        <p className="text-lg">
          Opening cash: <span className="font-semibold tabular-nums">{cents === null ? "—" : formatMoney(cents, currency)}</span>
        </p>
        {error && <ErrorBox>{error}</ErrorBox>}
        <Button className="h-12 w-full text-base" onClick={submit} disabled={open.isPending}>
          {open.isPending ? "Opening…" : "Open shift"}
        </Button>
      </div>
      <CashPad label="Cash in the drawer" value={text} onChange={setText} invalid={text !== "" && cents === null} />
    </div>
  );
}

function CloseShiftForm({
  openedBy,
  openedAt,
  openerId,
  onClosed,
}: {
  openedBy: string;
  openedAt: string;
  openerId: number;
  onClosed: (z: ShiftSummary) => void;
}) {
  const user = useCurrentUser();
  const currency = useCurrency();
  const close = useCloseShift();
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cents = parseCashAmount(text, false);
  const mayClose = canCloseShift(user, openerId);

  function ask() {
    if (cents === null) return setError("Count the cash in the drawer and enter the total.");
    setError(null);
    setConfirming(true);
  }

  async function submit() {
    if (cents === null) return;
    try {
      onClosed(await close.mutateAsync({ countedCash: cents, note }));
    } catch (e) {
      setError(String(e));
    } finally {
      setConfirming(false);
    }
  }

  return (
    <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)_20rem] gap-6 rounded-xl border p-6">
      <div className="space-y-3">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <Lock className="size-5" /> Close the shift
        </h2>
        <p className="text-muted-foreground">
          Open since {shortDateTime(openedAt)}, by {openedBy}.
        </p>
        {mayClose ? (
          <>
            <p className="text-sm text-muted-foreground">
              Count all the cash in the drawer and enter the total. The expected amount is shown after closing.
            </p>
            <label className="block text-sm font-medium">
              Note (optional)
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                rows={2}
                className="mt-1 text-base md:text-base"
              />
            </label>
            {error && <ErrorBox>{error}</ErrorBox>}
            <Button className="h-12 w-full text-base" onClick={ask} disabled={close.isPending}>
              {close.isPending ? "Closing…" : "Close shift"}
            </Button>
          </>
        ) : (
          <ErrorBox>Only {openedBy} or an admin can close this shift.</ErrorBox>
        )}
      </div>
      {mayClose && <CashPad label="Cash counted" value={text} onChange={setText} invalid={text !== "" && cents === null} />}

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close the shift?</AlertDialogTitle>
            <AlertDialogDescription>
              Cash counted: {cents === null ? "—" : formatMoney(cents, currency)}. No more sales can be made until a new shift is opened.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11 px-5 text-base">Back</AlertDialogCancel>
            <AlertDialogAction className="h-11 px-5 text-base" onClick={submit}>
              Close shift
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function usePrintZ() {
  const [state, setState] = useState<PrintState>(null);
  const [busy, setBusy] = useState(false);
  const print = useCallback(async (shiftId: number, reprint: boolean) => {
    setBusy(true);
    try {
      await printZReport(shiftId, reprint);
      setState({ tone: "ok", text: "Z-report sent to the printer." });
    } catch (e) {
      setState({ tone: "error", text: `Could not print: ${String(e)}` });
    } finally {
      setBusy(false);
    }
  }, []);
  return { state, busy, print };
}

function PrintStatus({ state }: { state: PrintState }) {
  if (!state) return null;
  return (
    <p role="status" className={cn("text-sm", state.tone === "error" ? "text-destructive" : "text-green-700")}>
      {state.text}
    </p>
  );
}

function ClosedResult({ z, onDone }: { z: ShiftSummary; onDone: () => void }) {
  const currency = useCurrency();
  const printer = usePrintZ();
  const printed = useRef(false);
  const { print } = printer;

  // Print once, as soon as the shift is closed.
  useEffect(() => {
    if (printed.current) return;
    printed.current = true;
    void print(z.shiftId, false);
  }, [print, z.shiftId]);

  return (
    <div className="max-w-3xl space-y-4 rounded-xl border p-6">
      <h2 className="text-xl font-semibold">Shift closed</h2>
      <ZReportView z={z} currency={currency} />
      <div className="flex items-center gap-3">
        <Button variant="outline" className="h-11 px-4 text-base" onClick={() => printer.print(z.shiftId, true)} disabled={printer.busy}>
          <Printer /> Print again
        </Button>
        <Button className="h-11 px-6 text-base" onClick={onDone}>
          Done
        </Button>
        <PrintStatus state={printer.state} />
      </div>
    </div>
  );
}

function PastShifts() {
  const user = useCurrentUser();
  const currency = useCurrency();
  const { data: shifts = [] } = useClosedShifts(can(user, "seeAnyShift") ? null : user.id);
  const [viewing, setViewing] = useState<ShiftSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const printer = usePrintZ();

  async function view(id: number) {
    try {
      setError(null);
      setViewing(await getShiftSummary(id));
    } catch (e) {
      setError(String(e));
    }
  }

  if (shifts.length === 0) return null;
  return (
    <div className="max-w-3xl space-y-2">
      <h2 className="text-lg font-semibold">Recent shifts</h2>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="rounded-lg border">
        <Table className="text-base">
          <TableHeader>
            <TableRow>
              <TableHead>Shift</TableHead>
              <TableHead>Opened by</TableHead>
              <TableHead>Closed</TableHead>
              <TableHead className="text-right">Cash</TableHead>
              <TableHead className="w-0">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shifts.map((s) => {
              const check = cashCheck(s.expected_cash, s.counted_cash);
              return (
                <TableRow key={s.id}>
                  <TableCell>#{s.id}</TableCell>
                  <TableCell>{s.opened_by}</TableCell>
                  <TableCell>{shortDateTime(s.closed_at)}</TableCell>
                  <TableCell
                    className={cn(
                      "text-right tabular-nums",
                      check.kind === "short" && "text-destructive",
                      check.kind === "over" && "text-amber-700",
                    )}
                  >
                    {check.kind === "exact" ? "Matched" : `${check.kind === "over" ? "Over" : "Short"} ${formatMoney(check.amount, currency)}`}
                  </TableCell>
                  <TableCell>
                    <Button variant="outline" className="h-10 px-4 text-sm" onClick={() => view(s.id)}>
                      View
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg">Z-report · shift #{viewing?.shiftId}</DialogTitle>
          </DialogHeader>
          {viewing && <ZReportView z={viewing} currency={currency} />}
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              className="h-11 px-4 text-base"
              onClick={() => viewing && printer.print(viewing.shiftId, true)}
              disabled={printer.busy}
            >
              <Printer /> Print
            </Button>
            <PrintStatus state={printer.state} />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkForUpdate, getVersion, installUpdate, updatesEnabled, type Update } from "@/lib/updates";
import { cn } from "@/lib/utils";

type State =
  | { step: "idle" }
  | { step: "checking" }
  | { step: "latest" }
  | { step: "available"; update: Update }
  | { step: "installing"; update: Update; percent: number | null }
  | { step: "error"; text: string };

/** App version and "Check for updates". Shown on the admin-only Settings page. */
export default function UpdatesSection() {
  const { data: version } = useQuery({ queryKey: ["app-version"], queryFn: getVersion });
  const { data: enabled } = useQuery({ queryKey: ["updates-enabled"], queryFn: updatesEnabled });
  const [state, setState] = useState<State>({ step: "idle" });

  async function checkNow() {
    setState({ step: "checking" });
    try {
      const update = await checkForUpdate();
      setState(update ? { step: "available", update } : { step: "latest" });
    } catch (err) {
      setState({ step: "error", text: `Could not check for updates: ${String(err)}` });
    }
  }

  async function install(update: Update) {
    setState({ step: "installing", update, percent: null });
    try {
      await installUpdate(update, (percent) => setState({ step: "installing", update, percent }));
    } catch (err) {
      setState({ step: "error", text: `The update failed: ${String(err)}` });
    }
  }

  const busy = state.step === "checking" || state.step === "installing";

  return (
    <section className="rounded-xl border p-5">
      <h2 className="text-lg font-semibold">App</h2>
      <p className="mb-4 text-sm text-muted-foreground">Version {version ?? "…"}</p>

      {enabled === false ? (
        <p className="text-sm text-muted-foreground">Automatic updates are not set up in this build. Install new versions from the installer.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {state.step === "available" || state.step === "installing" ? (
            <Button type="button" className="h-12 px-5 text-base" disabled={busy} onClick={() => install(state.update)}>
              <Download />
              {state.step === "installing"
                ? `Installing…${state.percent === null ? "" : ` ${state.percent}%`}`
                : `Install version ${state.update.version}`}
            </Button>
          ) : (
            <Button type="button" variant="outline" className="h-12 px-5 text-base" disabled={busy || enabled === undefined} onClick={checkNow}>
              <RefreshCw /> {state.step === "checking" ? "Checking…" : "Check for updates"}
            </Button>
          )}
          <p role="status" className={cn("text-sm", state.step === "error" ? "text-destructive" : "text-muted-foreground")}>
            {state.step === "latest" && "This is the newest version."}
            {state.step === "available" && "The app closes and restarts to install. Finish any sale first."}
            {state.step === "error" && state.text}
          </p>
        </div>
      )}
    </section>
  );
}

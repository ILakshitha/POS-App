import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseBackup, FolderOpen, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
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
import { ErrorBox, FormField, touchInput } from "@/components/FormField";
import {
  backupHealth,
  backupKindLabel,
  backupNow,
  formatFileSize,
  KEEP_AUTO,
  listBackups,
  restoreBackup,
  setBackupDir,
  type BackupFile,
} from "@/lib/backup";
import { localDate } from "@/lib/reports";
import { cn } from "@/lib/utils";

type Status = { tone: "ok" | "error"; text: string } | null;

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Backup folder, manual backup and restore. Shown to admins only (the commands check too). */
export default function BackupSection() {
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: ["backups"], queryFn: listBackups, staleTime: 0, refetchInterval: 60_000 });
  const [dir, setDir] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [restoring, setRestoring] = useState<BackupFile | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["backups"] });

  useEffect(() => {
    if (data && dir === null) setDir(data.isDefaultDir ? "" : data.dir);
  }, [data, dir]);

  const makeBackup = useMutation({
    mutationFn: backupNow,
    onSuccess: (path) => setStatus({ tone: "ok", text: `Backup saved: ${fileName(path)}` }),
    onError: (err) => setStatus({ tone: "error", text: String(err) }),
    onSettled: refresh,
  });
  const saveDir = useMutation({
    mutationFn: (value: string) => setBackupDir(value),
    onSuccess: (_, value) => {
      setStatus({ tone: "ok", text: value.trim() ? "Backup folder saved." : "Using the default backup folder." });
      setDir(value.trim());
    },
    onError: (err) => setStatus({ tone: "error", text: String(err) }),
    onSettled: refresh,
  });
  const restore = useMutation({
    mutationFn: (name: string) => restoreBackup(name),
    // On success the app restarts, so there is nothing more to show.
    onError: (err) => setStatus({ tone: "error", text: String(err) }),
    onSettled: refresh,
  });

  const busy = makeBackup.isPending || saveDir.isPending || restore.isPending;
  const health = data ? backupHealth(data.files, localDate(new Date())) : null;

  return (
    <section className="rounded-xl border p-5">
      <h2 className="text-lg font-semibold">Backups</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        A copy of the database is made automatically once a day; the newest {KEEP_AUTO} are kept. Use a USB drive or a synced
        folder so a copy survives if this computer fails.
      </p>

      {error && <ErrorBox>Could not list backups: {String(error)}</ErrorBox>}
      {isLoading && <p className="text-muted-foreground">Loading…</p>}

      {data && (
        <div className="space-y-4">
          {health && (
            <p className={cn("rounded-lg p-3 text-sm", health.ok ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-900")}>
              {health.text}
            </p>
          )}

          <FormField
            id="st-backup-dir"
            label="Backup folder"
            hint={`Full path. Leave empty for the default: ${data.isDefaultDir ? data.dir : "the app's data folder"}.`}
          >
            <div className="flex gap-2">
              <Input
                id="st-backup-dir"
                value={dir ?? ""}
                onChange={(e) => {
                  setDir(e.target.value);
                  setStatus(null);
                }}
                placeholder={data.isDefaultDir ? data.dir : ""}
                className={touchInput}
                autoComplete="off"
              />
              <Button type="button" variant="outline" className="h-12 px-5 text-base" disabled={busy} onClick={() => saveDir.mutate(dir ?? "")}>
                <FolderOpen /> {saveDir.isPending ? "Saving…" : "Use folder"}
              </Button>
            </div>
          </FormField>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" className="h-12 px-5 text-base" disabled={busy} onClick={() => makeBackup.mutate()}>
              <DatabaseBackup /> {makeBackup.isPending ? "Backing up…" : "Back up now"}
            </Button>
            {status && (
              <p role="status" className={cn("text-sm", status.tone === "error" ? "text-destructive" : "text-green-700")}>
                {status.text}
              </p>
            )}
          </div>

          {data.files.length === 0 ? (
            <p className="text-sm text-muted-foreground">No backups in this folder yet.</p>
          ) : (
            <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border">
              {data.files.map((f) => (
                <li key={f.name} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium tabular-nums">{f.takenAt}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {f.name} · {formatFileSize(f.size)}
                    </p>
                  </div>
                  <Badge variant={f.kind === "manual" ? "default" : "secondary"}>{backupKindLabel(f.kind)}</Badge>
                  <Button type="button" variant="outline" className="h-11 px-4 text-base" disabled={busy} onClick={() => setRestoring(f)}>
                    <RotateCcw /> Restore
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <AlertDialog open={restoring !== null} onOpenChange={(open) => !open && setRestoring(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this backup?</AlertDialogTitle>
            <AlertDialogDescription>
              All data will go back to {restoring?.takenAt}. Sales, stock changes and users added after that will be lost. A copy of
              the current data is saved first. The app restarts and everyone must log in again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11 px-5 text-base">Back</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="h-11 px-5 text-base"
              onClick={() => restoring && restore.mutate(restoring.name)}
            >
              Restore and restart
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

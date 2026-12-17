import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorBox, FormField, touchInput } from "@/components/FormField";
import { listUsers, saveUser, userFormErrors, type Role, type UserInput, type UserRow } from "@/lib/auth";
import { useAuthStore, useCurrentUser } from "@/stores/authStore";
import { cn } from "@/lib/utils";

/** Admin only: add cashiers and admins, change PINs and roles, turn accounts off. */
export default function UsersPage() {
  const { data: users = [], isLoading, error } = useQuery({ queryKey: ["users"], queryFn: listUsers });
  // `undefined` = closed, `null` = adding.
  const [editing, setEditing] = useState<UserRow | null | undefined>(undefined);
  const me = useCurrentUser();

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex items-center gap-4">
        <h1 className="text-2xl font-semibold">Users</h1>
        <Button className="ml-auto h-11 px-4 text-base" onClick={() => setEditing(null)}>
          <Plus /> Add user
        </Button>
      </div>
      <p className="text-muted-foreground">
        Cashiers can sell, hold bills, adjust stock and run their own shift. Only admins can change prices, see cost and
        profit, void sales, manage users and change settings.
      </p>
      {error && <ErrorBox>Could not load users: {String(error)}</ErrorBox>}
      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : (
        <div className="rounded-lg border">
          <Table className="text-base">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Username</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id} className={cn(!u.isActive && "text-muted-foreground")}>
                  <TableCell className="font-medium">
                    {u.name}
                    {u.id === me.id && <span className="ml-2 text-sm text-muted-foreground">(you)</span>}
                    {!u.isActive && (
                      <Badge variant="outline" className="ml-2">
                        Off
                      </Badge>
                    )}
                    {!u.hasPin && (
                      <Badge variant="outline" className="ml-2">
                        No PIN
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-sm">{u.username}</TableCell>
                  <TableCell className="capitalize">{u.role}</TableCell>
                  <TableCell>
                    <Button variant="outline" size="icon-lg" className="size-10" aria-label={`Edit ${u.name}`} onClick={() => setEditing(u)}>
                      <Pencil />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <UserDialog user={editing} onClose={() => setEditing(undefined)} />
    </div>
  );
}

function UserDialog({ user, onClose }: { user: UserRow | null | undefined; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useCurrentUser();
  const setSessionUser = useAuthStore((s) => s.setUser);
  const isNew = user === null;
  const [input, setInput] = useState<UserInput>({ id: null, name: "", role: "cashier", isActive: true, pin: "" });
  const [confirmPin, setConfirmPin] = useState("");
  const [errors, setErrors] = useState<Partial<Record<"name" | "pin", string>>>({});
  const [saveError, setSaveError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: saveUser,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["login-users"] });
    },
  });

  useEffect(() => {
    if (user === undefined) return;
    setInput(
      user
        ? { id: user.id, name: user.name, role: user.role, isActive: user.isActive, pin: "" }
        : { id: null, name: "", role: "cashier", isActive: true, pin: "" },
    );
    setConfirmPin("");
    setErrors({});
    setSaveError(null);
  }, [user]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found = userFormErrors(input, confirmPin);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaveError(null);
    try {
      const id = await save.mutateAsync(input);
      // Rust updated the session if you edited yourself; keep the UI in step.
      if (id === me.id) setSessionUser({ id, name: input.name.trim().replace(/\s+/g, " "), role: input.role });
      onClose();
    } catch (err) {
      setSaveError(String(err));
    }
  }

  const editingSelf = input.id === me.id;
  const pinProps = { type: "password", inputMode: "numeric" as const, autoComplete: "new-password", maxLength: 8, className: touchInput };

  return (
    <Dialog open={user !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle className="text-lg">{isNew ? "Add user" : `Edit ${user?.name}`}</DialogTitle>
            <DialogDescription>{isNew ? "They log in by tapping their name and entering this PIN." : "Leave the PIN empty to keep the current one."}</DialogDescription>
          </DialogHeader>

          <FormField id="user-name" label="Name" error={errors.name}>
            <Input
              id="user-name"
              autoFocus
              maxLength={40}
              value={input.name}
              onChange={(e) => setInput({ ...input, name: e.target.value })}
              aria-invalid={!!errors.name || undefined}
              className={touchInput}
            />
          </FormField>

          <div>
            <p className="mb-1.5 text-sm font-medium">Role</p>
            <div className="grid grid-cols-2 gap-2">
              {(["cashier", "admin"] as Role[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={input.role === r}
                  onClick={() => setInput({ ...input, role: r })}
                  className={cn(
                    "h-11 rounded-lg border text-base font-medium capitalize",
                    input.role === r ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
                  )}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <FormField id="user-pin" label={isNew ? "PIN" : "New PIN"} error={errors.pin} hint="4 to 8 digits">
              <Input
                id="user-pin"
                {...pinProps}
                value={input.pin}
                onChange={(e) => setInput({ ...input, pin: e.target.value.replace(/\D/g, "") })}
                aria-invalid={!!errors.pin || undefined}
              />
            </FormField>
            <FormField id="user-pin2" label="PIN again">
              <Input id="user-pin2" {...pinProps} value={confirmPin} onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ""))} />
            </FormField>
          </div>

          {!isNew && (
            <label className={cn("flex h-11 items-center gap-3 text-base", editingSelf && "text-muted-foreground")}>
              <input
                type="checkbox"
                className="size-5 accent-primary"
                checked={input.isActive}
                disabled={editingSelf}
                onChange={(e) => setInput({ ...input, isActive: e.target.checked })}
              />
              Can log in{editingSelf && " (you cannot turn off your own account)"}
            </label>
          )}

          {saveError && <ErrorBox>{saveError}</ErrorBox>}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11 px-5 text-base" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 px-5 text-base" disabled={save.isPending}>
              {save.isPending ? "Saving…" : isNew ? "Add user" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

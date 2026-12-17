import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorBox } from "@/components/FormField";
import { PinPad } from "@/components/PinPad";
import { listLoginUsers, login, type LoginUser, type SessionUser } from "@/lib/auth";
import { cn } from "@/lib/utils";

/** Tap your name, then enter your PIN. */
export default function LoginPage({ onLogin }: { onLogin: (user: SessionUser) => void }) {
  const { data: users = [], isLoading, error: loadError } = useQuery({
    queryKey: ["login-users"],
    queryFn: listLoginUsers,
    staleTime: 0,
  });
  const [selected, setSelected] = useState<LoginUser | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // With a single user there is nothing to choose.
  useEffect(() => {
    if (users.length === 1 && !selected) setSelected(users[0]);
  }, [users, selected]);

  function choose(user: LoginUser) {
    setSelected(user);
    setPin("");
    setError(null);
  }

  async function submit() {
    if (!selected || pin.length === 0 || busy) return;
    setBusy(true);
    try {
      const user = await login(selected.id, pin);
      onLogin(user);
    } catch (e) {
      setError(String(e));
      setPin("");
      setBusy(false);
    }
  }

  return (
    <div className="flex h-screen items-center justify-center bg-muted/40 p-6">
      <div className="grid w-full max-w-4xl grid-cols-[minmax(0,1fr)_22rem] gap-6 rounded-2xl border bg-background p-8 shadow-sm">
        <div className="flex min-h-0 flex-col">
          <h1 className="text-2xl font-semibold">Log in</h1>
          <p className="mb-4 text-sm text-muted-foreground">Tap your name.</p>
          {loadError && <ErrorBox>Could not load users: {String(loadError)}</ErrorBox>}
          {isLoading && <p className="text-muted-foreground">Loading…</p>}
          <div className="grid max-h-[28rem] grid-cols-2 content-start gap-3 overflow-auto pr-1">
            {users.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => choose(u)}
                aria-pressed={selected?.id === u.id}
                className={cn(
                  "flex h-20 items-center gap-3 rounded-xl border px-4 text-left select-none active:bg-muted",
                  selected?.id === u.id && "border-primary bg-primary text-primary-foreground active:bg-primary",
                )}
              >
                {u.role === "admin" ? <ShieldCheck className="size-7 shrink-0" /> : <UserRound className="size-7 shrink-0" />}
                <span className="min-w-0">
                  <span className="block truncate text-lg font-medium">{u.name}</span>
                  <span className="block text-sm capitalize opacity-75">{u.role}</span>
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <p className="h-7 text-center text-lg font-medium">
            {selected ? `PIN for ${selected.name}` : "Choose a user"}
          </p>
          <PinPad value={pin} onChange={setPin} onEnter={submit} disabled={!selected || busy} />
          {error && <ErrorBox>{error}</ErrorBox>}
          <Button className="h-12 w-full text-base" onClick={submit} disabled={!selected || pin.length === 0 || busy}>
            {busy ? "Checking…" : "Log in"}
          </Button>
        </div>
      </div>
    </div>
  );
}

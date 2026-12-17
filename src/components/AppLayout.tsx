import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router";
import {
  BarChart3,
  LogIn,
  Package,
  Settings,
  ShoppingCart,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getDb } from "@/lib/db";

const NAV: { to: string; label: string; icon: LucideIcon }[] = [
  { to: "/sales", label: "Sales", icon: ShoppingCart },
  { to: "/products", label: "Products", icon: Package },
  { to: "/reports", label: "Reports", icon: BarChart3 },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/login", label: "Login", icon: LogIn },
];

type DbState = { status: "loading" } | { status: "ready" } | { status: "error"; message: string };

function useDbStatus(): DbState {
  const [state, setState] = useState<DbState>({ status: "loading" });
  useEffect(() => {
    getDb()
      .then(() => setState({ status: "ready" }))
      .catch((err) => setState({ status: "error", message: String(err) }));
  }, []);
  return state;
}

export default function AppLayout() {
  const db = useDbStatus();

  return (
    <div className="flex h-screen bg-background text-foreground">
      <aside className="flex w-24 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground">
        <div className="py-4 text-center text-lg font-bold">POS</div>
        <nav className="flex flex-1 flex-col gap-1 px-2">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  "flex h-16 flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium transition-colors",
                  isActive
                    ? "bg-sidebar-primary text-sidebar-primary-foreground"
                    : "active:bg-sidebar-accent hover:bg-sidebar-accent",
                )
              }
            >
              <Icon className="size-6" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="px-2 py-3 text-center text-xs text-muted-foreground">
          DB{" "}
          {db.status === "loading" && "opening…"}
          {db.status === "ready" && <span className="text-green-700">ready</span>}
          {db.status === "error" && <span className="text-destructive">error</span>}
        </div>
      </aside>

      <main className="min-w-0 flex-1 overflow-auto p-5">
        {db.status === "error" && (
          <div role="alert" className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
            Could not open the database: {db.message}
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
}

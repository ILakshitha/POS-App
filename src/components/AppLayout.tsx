import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router";
import {
  BarChart3,
  BookUser,
  Clock,
  Gauge,
  LogOut,
  Package,
  ReceiptText,
  Settings,
  ShoppingCart,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getDb } from "@/lib/db";
import { can, logout, type Permission } from "@/lib/auth";
import { useAuthStore, useCurrentUser } from "@/stores/authStore";

const NAV: { to: string; label: string; icon: LucideIcon; permission?: Permission }[] = [
  { to: "/sales", label: "Sales", icon: ShoppingCart },
  { to: "/today", label: "Today", icon: Gauge },
  { to: "/products", label: "Products", icon: Package },
  { to: "/history", label: "History", icon: ReceiptText },
  { to: "/credit", label: "Credit", icon: BookUser },
  { to: "/shift", label: "Shift", icon: Clock },
  { to: "/reports", label: "Reports", icon: BarChart3 },
  { to: "/users", label: "Users", icon: Users, permission: "manageUsers" },
  { to: "/settings", label: "Settings", icon: Settings, permission: "settings" },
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
  const user = useCurrentUser();
  const setUser = useAuthStore((s) => s.setUser);

  async function signOut() {
    await logout();
    setUser(null);
  }

  return (
    <div className="flex h-screen bg-background text-foreground">
      <aside className="flex w-24 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground">
        <div className="py-3 text-center text-lg font-bold">POS</div>
        <nav className="flex flex-1 flex-col gap-1 px-2">
          {NAV.filter((n) => !n.permission || can(user, n.permission)).map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  "flex h-14 flex-col items-center justify-center gap-0.5 rounded-lg text-xs font-medium transition-colors",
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
        <div className="px-2 pb-1 text-center">
          <p className="truncate text-xs font-medium" title={user.name}>
            {user.name}
          </p>
          <p className="text-[11px] text-muted-foreground capitalize">{user.role}</p>
          <button
            type="button"
            onClick={signOut}
            className="mt-1 flex h-12 w-full flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium active:bg-sidebar-accent hover:bg-sidebar-accent"
          >
            <LogOut className="size-5" />
            Log out
          </button>
        </div>
        <div className="px-2 pb-2 text-center text-xs text-muted-foreground">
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

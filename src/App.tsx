import { useEffect, useState, type ReactNode } from "react";
import { createHashRouter, Navigate, RouterProvider } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import AppLayout from "@/components/AppLayout";
import SalesPage from "@/pages/SalesPage";
import ProductsPage from "@/pages/ProductsPage";
import ReportsPage from "@/pages/ReportsPage";
import SettingsPage from "@/pages/SettingsPage";
import ShiftPage from "@/pages/ShiftPage";
import HistoryPage from "@/pages/HistoryPage";
import TodayPage from "@/pages/TodayPage";
import CreditPage from "@/pages/CreditPage";
import UsersPage from "@/pages/UsersPage";
import LoginPage from "@/pages/LoginPage";
import SetupPage from "@/pages/SetupPage";
import { can, getAuthStatus, type Permission, type SessionUser } from "@/lib/auth";
import { useAuthStore } from "@/stores/authStore";

/** Sends users without the permission back to the Sales page. The Rust commands check again. */
function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  return can(user, permission) ? children : <Navigate to="/sales" replace />;
}

// Hash routing: the packaged app serves files, not a server that rewrites paths.
const router = createHashRouter([
  {
    element: <AppLayout />,
    children: [
      { index: true, element: <Navigate to="/sales" replace /> },
      { path: "sales", element: <SalesPage /> },
      { path: "today", element: <TodayPage /> },
      { path: "products", element: <ProductsPage /> },
      { path: "credit", element: <CreditPage /> },
      { path: "shift", element: <ShiftPage /> },
      { path: "history", element: <HistoryPage /> },
      { path: "reports", element: <ReportsPage /> },
      {
        path: "users",
        element: (
          <RequirePermission permission="manageUsers">
            <UsersPage />
          </RequirePermission>
        ),
      },
      {
        path: "settings",
        element: (
          <RequirePermission permission="settings">
            <SettingsPage />
          </RequirePermission>
        ),
      },
      { path: "*", element: <Navigate to="/sales" replace /> },
    ],
  },
]);

type Gate = { state: "loading" } | { state: "error"; message: string } | { state: "setup" } | { state: "login" } | { state: "in" };

export default function App() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const queryClient = useQueryClient();
  const [gate, setGate] = useState<Gate>({ state: "loading" });

  useEffect(() => {
    getAuthStatus()
      .then((status) => {
        // The Rust session survives a page reload in development.
        setUser(status.user);
        setGate({ state: status.needsSetup ? "setup" : status.user ? "in" : "login" });
      })
      .catch((err) => setGate({ state: "error", message: String(err) }));
  }, [setUser]);

  function enter(next: SessionUser) {
    // Start each login with fresh data, so nothing loaded for the last user is shown.
    queryClient.clear();
    setUser(next);
    setGate({ state: "in" });
  }

  // Logging out (anywhere) clears the user: show the login screen in the same render,
  // so no page is ever drawn without a user.
  const view = gate.state === "in" && !user ? "login" : gate.state;

  switch (view) {
    case "loading":
      return <div className="flex h-screen items-center justify-center text-muted-foreground">Opening…</div>;
    case "error":
      return (
        <div className="flex h-screen items-center justify-center p-6">
          <div role="alert" className="max-w-lg rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-destructive">
            Could not open the database: {gate.state === "error" && gate.message}
          </div>
        </div>
      );
    case "setup":
      return <SetupPage onDone={enter} />;
    case "login":
      return <LoginPage onLogin={enter} />;
    case "in":
      return <RouterProvider router={router} />;
  }
}

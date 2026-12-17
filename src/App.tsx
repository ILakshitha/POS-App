import { createHashRouter, Navigate, RouterProvider } from "react-router";
import AppLayout from "@/components/AppLayout";
import SalesPage from "@/pages/SalesPage";
import ProductsPage from "@/pages/ProductsPage";
import ReportsPage from "@/pages/ReportsPage";
import SettingsPage from "@/pages/SettingsPage";
import LoginPage from "@/pages/LoginPage";

// Hash routing: the packaged app serves files, not a server that rewrites paths.
const router = createHashRouter([
  {
    element: <AppLayout />,
    children: [
      { index: true, element: <Navigate to="/sales" replace /> },
      { path: "sales", element: <SalesPage /> },
      { path: "products", element: <ProductsPage /> },
      { path: "reports", element: <ReportsPage /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "login", element: <LoginPage /> },
      { path: "*", element: <Navigate to="/sales" replace /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}

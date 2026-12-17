import { create } from "zustand";
import type { SessionUser } from "@/lib/auth";

type AuthState = {
  /** Mirrors the Rust session (auth.rs), which is what commands actually check. */
  user: SessionUser | null;
  setUser: (user: SessionUser | null) => void;
};

/** Not persisted: after a restart the Rust session is empty, so everyone logs in again. */
export const useAuthStore = create<AuthState>()((set) => ({
  user: null,
  setUser: (user) => set({ user }),
}));

/** The logged-in user. Only use inside the logged-in app, where one always exists. */
export function useCurrentUser(): SessionUser {
  const user = useAuthStore((s) => s.user);
  if (!user) throw new Error("No user is logged in.");
  return user;
}

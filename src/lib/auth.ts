// Logins, users and what each role may do. PINs are checked and hashed in Rust
// (src-tauri/src/auth.rs); the UI only passes them through once.
// The Rust commands enforce the same role rules, so hiding a button here is a
// convenience, never the only check.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";

export type Role = "admin" | "cashier";

export type SessionUser = { id: number; name: string; role: Role };

export type AuthStatus = { needsSetup: boolean; user: SessionUser | null };

export type LoginUser = { id: number; name: string; role: Role };

export type UserRow = {
  id: number;
  name: string;
  username: string;
  role: Role;
  isActive: boolean;
  hasPin: boolean;
};

export type UserInput = {
  id: number | null;
  name: string;
  role: Role;
  isActive: boolean;
  /** Required for a new user. Empty keeps an existing user's PIN. */
  pin: string;
};

export const PIN_MIN = 4;
export const PIN_MAX = 8;

/** Same rule as `validate_pin` in auth.rs: 4 to 8 digits. Returns an error message or null. */
export function pinError(pin: string): string | null {
  return /^[0-9]{4,8}$/.test(pin) ? null : `A PIN must be ${PIN_MIN} to ${PIN_MAX} digits.`;
}

/** Errors for a new PIN typed twice, or null. */
export function newPinError(pin: string, confirm: string): string | null {
  return pinError(pin) ?? (pin === confirm ? null : "The two PINs do not match.");
}

/** Adds a digit to a PIN being typed, up to the longest PIN. */
export function pressPinKey(pin: string, key: string): string {
  if (key === "back") return pin.slice(0, -1);
  if (key === "clear") return "";
  if (!/^[0-9]$/.test(key) || pin.length >= PIN_MAX) return pin;
  return pin + key;
}

export type Permission =
  | "editProducts" // add, edit, import; sets prices and cost
  | "seeCost" // cost price and profit
  | "voidSales"
  | "manageUsers"
  | "settings"
  | "openDrawer" // open the drawer with no sale
  | "seeAnyShift";

const CASHIER: ReadonlySet<Permission> = new Set<Permission>([]);

/** What a role may do. Admins may do everything. */
export function can(user: Pick<SessionUser, "role"> | null | undefined, permission: Permission): boolean {
  if (!user) return false;
  return user.role === "admin" || CASHIER.has(permission);
}

/** Field errors for the add/edit user form, or an empty object. */
export function userFormErrors(input: UserInput, confirmPin: string): Partial<Record<"name" | "pin", string>> {
  const errors: Partial<Record<"name" | "pin", string>> = {};
  const name = input.name.trim();
  if (!name) errors.name = "Enter a name.";
  else if (name.length > 40) errors.name = "A name can be at most 40 characters.";
  if (input.id === null || input.pin !== "") {
    const pin = newPinError(input.pin, confirmPin);
    if (pin) errors.pin = pin;
  }
  return errors;
}

// ---------- Commands ----------

export async function getAuthStatus(): Promise<AuthStatus> {
  await getDb(); // the Rust commands use the pool getDb() opens
  return invoke<AuthStatus>("auth_status");
}

export function setupAdmin(name: string, pin: string): Promise<SessionUser> {
  return invoke<SessionUser>("setup_admin", { name, pin });
}

export function listLoginUsers(): Promise<LoginUser[]> {
  return invoke<LoginUser[]>("login_users");
}

export function login(userId: number, pin: string): Promise<SessionUser> {
  return invoke<SessionUser>("login", { userId, pin });
}

export function logout(): Promise<void> {
  return invoke("logout");
}

export function listUsers(): Promise<UserRow[]> {
  return invoke<UserRow[]>("list_users");
}

export function saveUser(user: UserInput): Promise<number> {
  return invoke<number>("save_user", { user: { ...user, pin: user.pin || null } });
}

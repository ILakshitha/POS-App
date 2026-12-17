// Shop and printer settings, stored as key/value text in the `settings` table.

import { getDb } from "./db";

export type SettingsMap = Record<string, string>;

export async function getAllSettings(): Promise<SettingsMap> {
  const db = await getDb();
  const rows = await db.select<{ key: string; value: string }[]>("SELECT key, value FROM settings");
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

/** Saves several settings in one statement, so they all change together. */
export async function saveSettings(values: SettingsMap): Promise<void> {
  const entries = Object.entries(values);
  if (entries.length === 0) return;
  const db = await getDb();
  const placeholders = entries.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(", ");
  await db.execute(
    `INSERT INTO settings (key, value) VALUES ${placeholders} ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    entries.flat(),
  );
}

// ---------- The Settings page form ----------

export type SettingsForm = {
  shopName: string;
  shopAddress: string;
  shopPhone: string;
  receiptFooter: string;
  taxRate: string; // percent, e.g. "18" or "2.5"
  printerType: "usb" | "network";
  printerAddress: string;
  paperWidth: "80" | "58";
  autoPrint: boolean;
  cashDrawerKick: boolean;
};

export type SettingsErrors = Partial<Record<keyof SettingsForm, string>>;

/** Basis points as a percentage: 1800 -> "18", 250 -> "2.5", 1825 -> "18.25". */
export function bpToPercentText(bp: number): string {
  if (!Number.isSafeInteger(bp) || bp <= 0) return "0";
  const whole = Math.floor(bp / 100);
  const fraction = bp % 100;
  if (fraction === 0) return String(whole);
  const digits = String(fraction).padStart(2, "0");
  return `${whole}.${digits.endsWith("0") ? digits[0] : digits}`;
}

export function settingsToForm(s: SettingsMap): SettingsForm {
  return {
    shopName: s.shop_name ?? "",
    shopAddress: s.shop_address ?? "",
    shopPhone: s.shop_phone ?? "",
    receiptFooter: s.receipt_footer ?? "",
    taxRate: bpToPercentText(Number(s.tax_rate_bp ?? "0")),
    printerType: s.printer_type === "network" ? "network" : "usb",
    printerAddress: s.printer_address ?? "",
    paperWidth: s.paper_width_mm === "58" ? "58" : "80",
    autoPrint: s.auto_print !== "0",
    cashDrawerKick: s.cash_drawer_kick !== "0",
  };
}

/** "18" -> 1800, "2.5" -> 250, "" -> 0. Null if not a percentage from 0 to 100 with up to 2 decimals. */
export function parsePercentToBp(text: string): number | null {
  let t = text.trim();
  if (t.endsWith("%")) t = t.slice(0, -1).trim();
  if (t === "") return 0;
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bp <= 10000 ? bp : null;
}

/** "192.168.1.50" or "192.168.1.50:9100". */
export function isValidPrinterIp(address: string): boolean {
  const [host, port, ...rest] = address.split(":");
  if (rest.length > 0) return false;
  const parts = host.split(".");
  const validHost = parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
  const validPort = port === undefined || (/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535);
  return validHost && validPort;
}

export function validateSettings(
  form: SettingsForm,
  isWindows: boolean,
): { ok: true; values: SettingsMap } | { ok: false; errors: SettingsErrors } {
  const errors: SettingsErrors = {};
  if (form.shopName.trim() === "") errors.shopName = "Enter the shop name for the receipt.";

  const taxBp = parsePercentToBp(form.taxRate);
  if (taxBp === null) errors.taxRate = "Enter a percentage from 0 to 100, such as 18 or 2.5.";

  const address = form.printerAddress.trim();
  if (form.printerType === "network" && !isValidPrinterIp(address)) {
    errors.printerAddress = "Enter the printer's IP address, such as 192.168.1.50 or 192.168.1.50:9100.";
  } else if (form.printerType === "usb" && isWindows && address === "") {
    errors.printerAddress = "Enter the printer's name exactly as Windows shows it.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    values: {
      shop_name: form.shopName.trim(),
      shop_address: form.shopAddress.trim(),
      shop_phone: form.shopPhone.trim(),
      receipt_footer: form.receiptFooter.trim(),
      tax_rate_bp: String(taxBp),
      printer_type: form.printerType,
      printer_address: address,
      paper_width_mm: form.paperWidth,
      auto_print: form.autoPrint ? "1" : "0",
      cash_drawer_kick: form.cashDrawerKick ? "1" : "0",
    },
  };
}

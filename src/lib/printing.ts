// Receipt printing. The bytes are built and sent by Rust (src-tauri/src/printer.rs).

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";

/** Prints a saved sale. A reprint is marked REPRINT and never opens the drawer. */
export async function printReceipt(saleId: number, reprint = false): Promise<void> {
  await getDb();
  await invoke("print_receipt", { saleId, reprint });
}

export async function printTestPage(): Promise<void> {
  await getDb();
  await invoke("print_test_page");
}

export async function openCashDrawer(): Promise<void> {
  await getDb();
  await invoke("open_cash_drawer");
}

/** The most recent sale, for "Reprint last receipt". */
export async function getLastSaleId(): Promise<number | null> {
  const db = await getDb();
  const rows = await db.select<{ id: number }[]>("SELECT id FROM sales ORDER BY id DESC LIMIT 1");
  return rows[0]?.id ?? null;
}

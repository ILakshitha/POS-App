import { describe, expect, it } from "vitest";
import {
  bpToPercentText,
  isValidPrinterIp,
  parsePercentToBp,
  settingsToForm,
  validateSettings,
  type SettingsForm,
} from "./settings";

const defaults = settingsToForm({
  shop_name: "My Shop",
  shop_address: "",
  shop_phone: "",
  receipt_footer: "Thank you! Come again.",
  currency: "Rs",
  tax_rate_bp: "0",
  printer_type: "usb",
  printer_address: "",
  paper_width_mm: "80",
  cash_drawer_kick: "1",
  auto_print: "1",
});

describe("settingsToForm", () => {
  it("reads the defaults from migrations 001 and 003", () => {
    expect(defaults).toEqual({
      shopName: "My Shop",
      shopAddress: "",
      shopPhone: "",
      receiptFooter: "Thank you! Come again.",
      taxRate: "0",
      printerType: "usb",
      printerAddress: "",
      paperWidth: "80",
      autoPrint: true,
      cashDrawerKick: true,
    });
  });
});

describe("tax rate as a percentage", () => {
  it.each([
    [0, "0"],
    [1800, "18"],
    [250, "2.5"],
    [1825, "18.25"],
    [1805, "18.05"],
    [10000, "100"],
  ])("%i bp shows as %s", (bp, text) => {
    expect(bpToPercentText(bp)).toBe(text);
    expect(parsePercentToBp(text)).toBe(bp);
  });

  it.each([
    ["", 0],
    ["18%", 1800],
    [" 2.5 % ", 250],
  ])("reads %j as %i bp", (text, bp) => {
    expect(parsePercentToBp(text)).toBe(bp);
  });

  it.each(["101", "-1", "1.234", "abc", "18,5"])("rejects %j", (text) => {
    expect(parsePercentToBp(text)).toBeNull();
  });
});

describe("isValidPrinterIp", () => {
  it.each(["192.168.1.50", "10.0.0.9:9100", "0.0.0.0:1"])("accepts %s", (a) => {
    expect(isValidPrinterIp(a)).toBe(true);
  });

  it.each(["", "printer.local", "300.1.1.1", "10.0.0.9:99999", "10.0.0", "10.0.0.9:", "1.2.3.4:5:6"])("rejects %j", (a) => {
    expect(isValidPrinterIp(a)).toBe(false);
  });
});

describe("validateSettings", () => {
  const form = (patch: Partial<SettingsForm>): SettingsForm => ({ ...defaults, ...patch });

  it("turns the form into settings rows", () => {
    expect(
      validateSettings(
        form({ shopName: " Lanka Mart ", taxRate: "18", printerType: "network", printerAddress: " 192.168.1.50 " }),
        false,
      ),
    ).toEqual({
      ok: true,
      values: {
        shop_name: "Lanka Mart",
        shop_address: "",
        shop_phone: "",
        receipt_footer: "Thank you! Come again.",
        tax_rate_bp: "1800",
        printer_type: "network",
        printer_address: "192.168.1.50",
        paper_width_mm: "80",
        auto_print: "1",
        cash_drawer_kick: "1",
      },
    });
  });

  it("needs a shop name and a valid tax rate", () => {
    expect(validateSettings(form({ shopName: " ", taxRate: "200" }), false)).toEqual({
      ok: false,
      errors: { shopName: expect.any(String), taxRate: expect.any(String) },
    });
  });

  it("needs a valid IP for a network printer", () => {
    expect(validateSettings(form({ printerType: "network", printerAddress: "" }), false).ok).toBe(false);
  });

  it("allows an empty USB address on Linux (defaults to /dev/usb/lp0) but not on Windows", () => {
    expect(validateSettings(form({ printerType: "usb", printerAddress: "" }), false).ok).toBe(true);
    expect(validateSettings(form({ printerType: "usb", printerAddress: "" }), true).ok).toBe(false);
    expect(validateSettings(form({ printerType: "usb", printerAddress: "EPSON TM-T82" }), true).ok).toBe(true);
  });
});

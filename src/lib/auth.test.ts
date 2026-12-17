import { describe, expect, it } from "vitest";
import { can, newPinError, pinError, pressPinKey, userFormErrors, type Permission, type UserInput } from "./auth";

describe("pinError", () => {
  it("accepts 4 to 8 digits", () => {
    for (const pin of ["1234", "00000000", "987654"]) expect(pinError(pin)).toBeNull();
  });
  it("refuses anything else", () => {
    for (const pin of ["", "123", "123456789", "12a4", " 1234", "12.4"]) expect(pinError(pin)).not.toBeNull();
  });
});

describe("newPinError", () => {
  it("needs the PIN twice", () => {
    expect(newPinError("2468", "2468")).toBeNull();
    expect(newPinError("2468", "2469")).toBe("The two PINs do not match.");
    expect(newPinError("12", "12")).toMatch(/4 to 8 digits/);
  });
});

describe("pressPinKey", () => {
  it("adds digits up to 8", () => {
    expect(pressPinKey("", "1")).toBe("1");
    expect(pressPinKey("1234567", "8")).toBe("12345678");
    expect(pressPinKey("12345678", "9")).toBe("12345678");
  });
  it("deletes and clears", () => {
    expect(pressPinKey("123", "back")).toBe("12");
    expect(pressPinKey("", "back")).toBe("");
    expect(pressPinKey("123", "clear")).toBe("");
  });
  it("ignores other keys", () => {
    expect(pressPinKey("12", ".")).toBe("12");
    expect(pressPinKey("12", "00")).toBe("12");
  });
});

describe("can", () => {
  const all: Permission[] = ["editProducts", "seeCost", "voidSales", "manageUsers", "settings", "openDrawer", "seeAnyShift"];
  it("lets an admin do everything", () => {
    for (const p of all) expect(can({ role: "admin" }, p)).toBe(true);
  });
  it("keeps cashiers from prices, cost, voids and admin pages", () => {
    for (const p of all) expect(can({ role: "cashier" }, p)).toBe(false);
  });
  it("refuses when nobody is logged in", () => {
    expect(can(null, "editProducts")).toBe(false);
    expect(can(undefined, "seeCost")).toBe(false);
  });
});

describe("userFormErrors", () => {
  const base: UserInput = { id: null, name: "Kamal", role: "cashier", isActive: true, pin: "1357" };
  it("accepts a valid new user", () => {
    expect(userFormErrors(base, "1357")).toEqual({});
  });
  it("needs a name and a PIN for a new user", () => {
    expect(userFormErrors({ ...base, name: "  " }, "1357")).toEqual({ name: "Enter a name." });
    expect(userFormErrors({ ...base, name: "x".repeat(41) }, "1357").name).toMatch(/40/);
    expect(userFormErrors({ ...base, pin: "" }, "").pin).toMatch(/4 to 8/);
    expect(userFormErrors(base, "1358").pin).toBe("The two PINs do not match.");
  });
  it("keeps an existing user's PIN when left empty", () => {
    expect(userFormErrors({ ...base, id: 3, pin: "" }, "")).toEqual({});
    expect(userFormErrors({ ...base, id: 3, pin: "99" }, "99").pin).toMatch(/4 to 8/);
  });
});

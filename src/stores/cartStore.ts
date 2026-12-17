import { create } from "zustand";
import { persist } from "zustand/middleware";
import * as cart from "@/lib/cart";
import type { Cart, CartProduct } from "@/lib/cart";

type CartState = {
  cart: Cart;
  add: (product: CartProduct, qty?: number) => void;
  setQty: (productId: number, qty: number) => void;
  remove: (productId: number) => void;
  setLineDiscount: (productId: number, cents: number) => void;
  setBillDiscount: (cents: number) => void;
  replace: (next: Cart) => void;
  clear: () => void;
};

/** The bill being rung up. Kept in local storage so a reload does not lose it. */
export const useCartStore = create<CartState>()(
  persist(
    (set) => ({
      cart: cart.EMPTY_CART,
      add: (product, qty = 1) => set((s) => ({ cart: cart.addItem(s.cart, product, qty) })),
      setQty: (productId, qty) => set((s) => ({ cart: cart.changeQty(s.cart, productId, qty) })),
      remove: (productId) => set((s) => ({ cart: cart.removeLine(s.cart, productId) })),
      setLineDiscount: (productId, cents) => set((s) => ({ cart: cart.setLineDiscount(s.cart, productId, cents) })),
      setBillDiscount: (cents) => set((s) => ({ cart: cart.setBillDiscount(s.cart, cents) })),
      replace: (next) => set({ cart: next }),
      clear: () => set({ cart: cart.EMPTY_CART }),
    }),
    { name: "pos-cart", version: 1 },
  ),
);

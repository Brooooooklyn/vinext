/**
 * The cart lives in a cookie, so that it needs no account and no database. The value is a list of
 * lines, `<sku>.<quantity>` joined by `_`, which needs no escaping: "SHO-00249.1_JAC-00042-SLA-M.2".
 * The cookie is not HTTP-only: the header reads it in the browser, so that static pages can show it.
 */
export type Cart = Map<string, number>;

export type AddToCartInput = { sku: string; quantity: number };
/** `count` is the number of items in the cart now. */
export type AddToCartResult = { ok: true; count: number } | { ok: false; message: string };

export const CART_COOKIE = "cart";
export const CART_SECONDS = 60 * 60 * 24 * 30;
export const MAX_QUANTITY = 10;
/** Keeps the cookie below the 4 KB that browsers store. */
export const MAX_LINES = 50;

/** A product, "SHO-00249", or one of its variants, "HEA-00004-NAV-ONE-SIZE". */
export const SKU_PATTERN = /^[A-Z]{3}-\d{5}(-[A-Z0-9]{1,8}){0,3}$/;

/** Reads the cookie's value. The customer can change it, so lines that make no sense are dropped. */
export function parseCart(value: string | undefined): Cart {
  const cart: Cart = new Map();
  for (const line of value?.split("_").slice(0, MAX_LINES) ?? []) {
    const [sku = "", quantity] = line.split(".");
    const count = Number(quantity);
    if (SKU_PATTERN.test(sku) && Number.isInteger(count) && count > 0) {
      cart.set(sku, Math.min(count, MAX_QUANTITY));
    }
  }
  return cart;
}

export function serializeCart(cart: Cart): string {
  return [...cart].map(([sku, quantity]) => `${sku}.${quantity}`).join("_");
}

/** The number of items, which is what the header shows. */
export function countItems(cart: Cart): number {
  let count = 0;
  for (const quantity of cart.values()) count += quantity;
  return count;
}

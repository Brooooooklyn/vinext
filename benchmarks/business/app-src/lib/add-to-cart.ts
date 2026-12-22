import { z } from "zod";
import {
  type AddToCartResult,
  countItems,
  MAX_LINES,
  MAX_QUANTITY,
  parseCart,
  serializeCart,
  SKU_PATTERN,
} from "./cart";

const inputSchema = z.object({
  sku: z.string().regex(SKU_PATTERN),
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
});

/**
 * Adds an item to the cart in `cookie`. The Server Action and the Pages Router's API route share it,
 * and each stores the new `cookie` that it returns in its own way. It is undefined if nothing
 * changed. `input` comes from the network, so it can be anything.
 */
export function addItem(
  cookie: string | undefined,
  input: unknown,
): { result: AddToCartResult; cookie?: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return refuse("This item cannot be added.");
  const { sku, quantity } = parsed.data;

  const cart = parseCart(cookie);
  const inCart = cart.get(sku) ?? 0;
  if (inCart === 0 && cart.size === MAX_LINES) return refuse("Your cart is full.");
  if (inCart + quantity > MAX_QUANTITY) {
    return refuse(`The limit is ${MAX_QUANTITY} per customer.`);
  }

  cart.set(sku, inCart + quantity);
  return { result: { ok: true, count: countItems(cart) }, cookie: serializeCart(cart) };
}

function refuse(message: string): { result: AddToCartResult } {
  return { result: { ok: false, message } };
}

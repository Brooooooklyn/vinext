"use server";

import { cookies } from "next/headers";
import { addItem } from "@/lib/add-to-cart";
import { type AddToCartInput, type AddToCartResult, CART_COOKIE, CART_SECONDS } from "@/lib/cart";

export type { AddToCartInput, AddToCartResult };

/** Adds an item to the cart cookie, and returns how many items the cart holds now. */
export async function addToCart(input: AddToCartInput): Promise<AddToCartResult> {
  const cookieStore = await cookies();
  const { result, cookie } = addItem(cookieStore.get(CART_COOKIE)?.value, input);
  if (cookie !== undefined) {
    cookieStore.set(CART_COOKIE, cookie, { path: "/", maxAge: CART_SECONDS, sameSite: "lax" });
  }
  return result;
}

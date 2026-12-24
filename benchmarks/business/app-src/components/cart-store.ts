import { useSyncExternalStore } from "react";
import { CART_COOKIE, countItems, parseCart } from "@/lib/cart";

const listeners = new Set<() => void>();

/** Tells the header that a Server Action has changed the cart cookie. */
export function notifyCartChanged() {
  for (const listener of listeners) listener();
}

/** Number of items in the cart. It is 0 on the server, where most pages are the same for everybody. */
export function useCartCount(): number {
  return useSyncExternalStore(subscribe, readCount, () => 0);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab may have changed the cart in the meantime.
  window.addEventListener("focus", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("focus", listener);
  };
}

function readCount(): number {
  const prefix = `${CART_COOKIE}=`;
  const cookie = document.cookie.split("; ").find((entry) => entry.startsWith(prefix));
  return countItems(parseCart(cookie?.slice(prefix.length)));
}

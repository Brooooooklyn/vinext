import { useState } from "react";
import type { AddToCartInput, AddToCartResult } from "@/app/actions";
import { notifyCartChanged } from "@/components/cart-store";

type Props = {
  sku: string;
  /** What the button adds, for screen readers. */
  name: string;
  quantity?: number;
  disabled?: boolean;
};

async function postToCart(input: AddToCartInput): Promise<AddToCartResult> {
  try {
    const response = await fetch("/api/legacy/cart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    return (await response.json()) as AddToCartResult;
  } catch {
    return { ok: false, message: "The cart cannot be reached. Try again." };
  }
}

/** The same button as components/AddToCart.tsx, with an API route instead of a Server Action. */
export function AddToCart({ sku, name, quantity = 1, disabled = false }: Props) {
  const [isPending, setPending] = useState(false);
  const [isAdded, setAdded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setPending(true);
    const result = await postToCart({ sku, quantity });
    setPending(false);
    setAdded(result.ok);
    setError(result.ok ? null : result.message);
    if (result.ok) notifyCartChanged();
  }

  return (
    <>
      <button
        type="button"
        className="add-to-cart"
        disabled={disabled}
        aria-busy={isPending}
        onClick={isPending ? undefined : add}
        data-testid="add-to-cart"
      >
        {disabled ? "Sold out" : isAdded ? "Added to cart" : "Add to cart"}
        <span className="visually-hidden">: {name}</span>
      </button>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

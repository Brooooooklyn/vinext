"use client";

import { useState, useTransition } from "react";
import { addToCart } from "@/app/actions";
import { notifyCartChanged } from "./cart-store";

type Props = {
  sku: string;
  /** What the button adds, for screen readers: a page may show many of these buttons. */
  name: string;
  quantity?: number;
  disabled?: boolean;
};

export function AddToCart({ sku, name, quantity = 1, disabled = false }: Props) {
  const [isPending, startTransition] = useTransition();
  const [isAdded, setAdded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function add() {
    startTransition(async () => {
      try {
        const result = await addToCart({ sku, quantity });
        setAdded(result.ok);
        setError(result.ok ? null : result.message);
        if (result.ok) notifyCartChanged();
      } catch {
        setError("The store cannot be reached. Try again in a moment.");
      }
    });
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

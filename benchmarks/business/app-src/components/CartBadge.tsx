"use client";

import { useState } from "react";
import { useCartCount } from "./cart-store";

export function CartBadge() {
  const count = useCartCount();
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="cart">
      <button
        type="button"
        className="cart-button"
        aria-expanded={isOpen}
        aria-controls="cart-panel"
        onClick={() => setOpen(!isOpen)}
        data-testid="cart-button"
      >
        Cart
        <span className="cart-count" data-testid="cart-count">
          {count}
        </span>
      </button>
      <div className="cart-panel" id="cart-panel" hidden={!isOpen}>
        <p>
          <strong>
            {count === 0 ? "Your cart is empty." : `${count} ${count === 1 ? "item" : "items"}`}
          </strong>
        </p>
        <p className="muted">Shipping is free for orders over $75.</p>
      </div>
    </div>
  );
}

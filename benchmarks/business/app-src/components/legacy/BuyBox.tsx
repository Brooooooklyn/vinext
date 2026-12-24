import { useState } from "react";
import { StockNote } from "@/components/StockNote";
import { MAX_QUANTITY } from "@/lib/cart";
import type { ProductVariant } from "@/lib/types";
import { AddToCart } from "./AddToCart";

const QUANTITIES = Array.from({ length: MAX_QUANTITY }, (_, index) => index + 1);

const unique = (values: string[]) => [...new Set(values)];

type Props = { name: string; variants: ProductVariant[] };

/**
 * The same markup as components/BuyBox.tsx, which cannot be used here: its button imports a Server
 * Action, and those fail in the Pages Router. Keep the two in step.
 */
export function BuyBox({ name, variants }: Props) {
  const [color, setColor] = useState(variants[0]?.color);
  const [size, setSize] = useState(variants[0]?.size);
  const [quantity, setQuantity] = useState(1);
  const variant = variants.find((option) => option.color === color && option.size === size);
  if (!variant) return null;

  return (
    <div className="buy-box" data-testid="buy-box">
      <div className="buy-box-options">
        <label className="field">
          <span>Color</span>
          <select
            className="select"
            value={color}
            onChange={(event) => setColor(event.target.value)}
          >
            {unique(variants.map((option) => option.color)).map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Size</span>
          <select className="select" value={size} onChange={(event) => setSize(event.target.value)}>
            {unique(variants.map((option) => option.size)).map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Quantity</span>
          <select
            className="select"
            value={quantity}
            onChange={(event) => setQuantity(Number(event.target.value))}
          >
            {QUANTITIES.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
      </div>
      <StockNote stock={variant.stock} />
      <AddToCart
        sku={variant.sku}
        name={`${name}, ${variant.color}, ${variant.size}`}
        quantity={quantity}
        disabled={variant.stock === 0}
      />
    </div>
  );
}

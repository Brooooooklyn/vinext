import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import type { ProductSummary } from "@/lib/types";
import { Price } from "./Price";
import { ProductBadge } from "./ProductBadge";
import { Rating } from "./Rating";

type Props = {
  product: ProductSummary;
  /** One line below the price, such as why the product is recommended. */
  note?: string;
  /** Shown below the card's link, such as an <AddToCart> button. */
  action?: ReactNode;
};

export function ProductCard({ product, note, action }: Props) {
  return (
    <article className="product-card" data-testid="product-card">
      <Link href={`/products/${product.id}`}>
        <Image src={product.image} alt="" width={480} height={360} />
        <ProductBadge badge={product.badge} />
        <div className="product-card-body">
          <p className="product-card-brand">{product.brand}</p>
          <h3>{product.name}</h3>
          <Rating value={product.rating} count={product.reviewCount} />
          <Price cents={product.priceCents} compareAtCents={product.compareAtCents} />
          {note ? <p className="muted">{note}</p> : null}
        </div>
      </Link>
      {action ? <div className="product-card-footer">{action}</div> : null}
    </article>
  );
}

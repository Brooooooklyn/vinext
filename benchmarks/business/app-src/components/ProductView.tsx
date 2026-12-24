import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatCents, formatLabel } from "@/components/admin/format";
import type { ProductPageData } from "@/lib/product-page";
import type { Product } from "@/lib/types";
import { Breadcrumbs } from "./Breadcrumbs";
import { Price } from "./Price";
import { ProductBadge } from "./ProductBadge";
import { ProductCard } from "./ProductCard";
import { Rating } from "./Rating";
import { Reviews } from "./Reviews";

type Props = ProductPageData & {
  buyBox: ReactNode;
  /** The signed-in customer, or null for a guest. Leave it out on pages that everybody shares. */
  customerName?: string | null;
};

/** The product page of both routers. */
export function ProductView({ product, reviews, related, buyBox, customerName }: Props) {
  const { shipping } = product;
  return (
    <div className="container page" data-testid="product-page">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toStructuredData(product) }}
      />
      <Breadcrumbs
        parents={[
          { href: "/", label: "Home" },
          { href: `/category/${product.category}`, label: formatLabel(product.category) },
        ]}
        current={product.name}
      />

      <div className="product-hero">
        <Image
          className="product-image"
          src={product.image}
          alt={product.name}
          width={480}
          height={480}
          preload
        />
        <div className="product-facts">
          <ProductBadge badge={product.badge} />
          <p className="muted">{product.brand}</p>
          <h1 data-testid="product-name">{product.name}</h1>
          <Rating value={product.rating} count={product.reviewCount} />
          <Price cents={product.priceCents} compareAtCents={product.compareAtCents} />
          <p>{product.description}</p>
          {buyBox}
          {customerName === undefined ? null : <Greeting name={customerName} />}
          <p className="muted">
            Arrives in {shipping.estimate}. Free shipping over {formatCents(shipping.freeOverCents)}
            , free returns for {shipping.returnsDays} days.
          </p>
        </div>
      </div>

      <div className="product-details">
        <section aria-labelledby="highlights-heading">
          <h2 id="highlights-heading">Why we sell it</h2>
          <ul className="checklist">
            {product.highlights.map((highlight) => (
              <li key={highlight}>{highlight}</li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="specs-heading">
          <h2 id="specs-heading">Specifications</h2>
          <table data-testid="specs">
            <tbody>
              <tr>
                <th scope="row">Item number</th>
                <td>{product.sku}</td>
              </tr>
              {product.specs.map(({ label, value }) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <Reviews reviews={reviews} />

      <section className="section" aria-labelledby="related-heading" data-testid="related">
        <h2 id="related-heading">You may also like</h2>
        <ul className="product-grid">
          {related.items.map((item) => (
            <li key={item.id}>
              <ProductCard product={item} note={item.reason} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Greeting({ name }: { name: string | null }) {
  return (
    <p data-testid="greeting">
      {name === null ? (
        <>
          <Link href="/login" prefetch={false}>
            Sign in
          </Link>{" "}
          to earn points with this order.
        </>
      ) : (
        <>Hi {name}, you earn points with this order.</>
      )}
    </p>
  );
}

/** schema.org data, from which search engines show the price and the rating. */
function toStructuredData(product: Product): string {
  const data = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description,
    sku: product.sku,
    image: product.image,
    brand: { "@type": "Brand", name: product.brand },
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: product.rating,
      reviewCount: product.reviewCount,
    },
    offers: {
      "@type": "Offer",
      price: (product.priceCents / 100).toFixed(2),
      priceCurrency: product.currency,
      availability: `https://schema.org/${product.stock > 0 ? "InStock" : "OutOfStock"}`,
    },
  };
  // "<" would let a product text close the script element.
  return JSON.stringify(data).replaceAll("<", "\\u003c");
}

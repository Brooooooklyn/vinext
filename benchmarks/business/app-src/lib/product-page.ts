import type { Metadata } from "next";
import {
  type FetchOptions,
  fetchProduct,
  fetchRelated,
  fetchReviews,
  type ProductId,
} from "./backend";
import type { Product, ProductReviews, RelatedProducts } from "./types";

export type ProductPageData = {
  product: Product;
  reviews: ProductReviews;
  related: RelatedProducts;
};

/** The three parallel requests behind every product page. Null if there is no such product. */
export async function loadProductPage(
  id: ProductId,
  options?: FetchOptions,
): Promise<ProductPageData | null> {
  const [product, reviews, related] = await Promise.all([
    fetchProduct(id, options),
    fetchReviews(id, options),
    fetchRelated(id, options),
  ]);
  return product && reviews && related ? { product, reviews, related } : null;
}

/**
 * Call it with the options that the page gives to `loadProductPage`: equal GETs of one render are
 * sent once, so this adds no request.
 */
export async function loadProductMetadata(
  id: ProductId,
  options?: FetchOptions,
): Promise<Metadata> {
  const product = await fetchProduct(id, options);
  if (!product) return { title: "Product not found" };
  const title = `${product.name} by ${product.brand}`;
  return {
    title,
    description: product.description.slice(0, 160),
    alternates: { canonical: `/products/${product.id}` },
    openGraph: { title, description: product.highlights.join(". "), images: [product.image] },
  };
}

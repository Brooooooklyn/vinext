import { getProducts } from "./data";
import type { ProductSummary } from "./types";

const SORTS = {
  relevance: undefined,
  price: (a: ProductSummary, b: ProductSummary) => a.priceCents - b.priceCents || a.id - b.id,
  "price-desc": (a: ProductSummary, b: ProductSummary) =>
    b.priceCents - a.priceCents || a.id - b.id,
  rating: (a: ProductSummary, b: ProductSummary) =>
    b.rating - a.rating || b.reviewCount - a.reviewCount || a.id - b.id,
};

export type SearchSort = keyof typeof SORTS;

export type SearchQuery = {
  q: string;
  sort: SearchSort;
  limit: number;
  offset: number;
};

export type SearchResult = {
  query: string;
  sort: SearchSort;
  total: number;
  limit: number;
  offset: number;
  products: ProductSummary[];
};

const MAX_LIMIT = 100;

function integer(value: string | null | undefined, fallback: number, min: number, max: number) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isNaN(parsed) ? fallback : Math.min(Math.max(parsed, min), max);
}

/** Reads a search from query parameters. `get` returns the value of a parameter. */
export function parseSearch(get: (name: string) => string | null | undefined): SearchQuery {
  const sort = get("sort") ?? "relevance";
  return {
    q: (get("q") ?? "").trim().slice(0, 100),
    sort: Object.hasOwn(SORTS, sort) ? (sort as SearchSort) : "relevance",
    limit: integer(get("limit"), 24, 1, MAX_LIMIT),
    offset: integer(get("offset"), 0, 0, Number.MAX_SAFE_INTEGER),
  };
}

/** How well a product matches all of the terms, or 0 if one of them is missing. */
function score(product: ProductSummary, terms: string[]): number {
  const name = product.name.toLowerCase();
  const brand = product.brand.toLowerCase();
  let points = product.rating / 5 + Math.min(product.reviewCount, 1000) / 1000;
  for (const term of terms) {
    if (name.includes(term)) points += 4;
    else if (brand.includes(term)) points += 2;
    else if (product.category.includes(term)) points += 1;
    else return 0;
  }
  return points;
}

/** Filters, ranks and pages the local catalogue. */
export function searchProducts({ q, sort, limit, offset }: SearchQuery): SearchResult {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches: { product: ProductSummary; score: number }[] = [];
  for (const product of getProducts()) {
    const points = score(product, terms);
    if (points > 0) matches.push({ product, score: points });
  }

  const compare = SORTS[sort];
  matches.sort(
    compare
      ? (a, b) => compare(a.product, b.product)
      : (a, b) => b.score - a.score || a.product.id - b.product.id,
  );

  return {
    query: q,
    sort,
    total: matches.length,
    limit,
    offset,
    products: matches.slice(offset, offset + limit).map(({ product }) => product),
  };
}

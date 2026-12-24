import { backendUrl } from "./env";
import type {
  Article,
  CategoryListing,
  ListingSort,
  Product,
  ProductReviews,
  RelatedProducts,
  User,
  Widget,
  WidgetName,
} from "./types";

/**
 * Passed to `fetch` as is, so each route chooses its caching: `{ cache: "no-store" }` for live
 * data, `{ next: { revalidate: 300 } }` for the data cache, nothing for the route's own default.
 */
export type FetchOptions = Pick<RequestInit, "cache" | "signal" | "headers"> & {
  next?: { revalidate?: number | false; tags?: string[] };
};

export class BackendError extends Error {
  readonly path: string;
  readonly status: number;

  constructor(path: string, status: number) {
    super(`The backend answered ${status} to GET ${path}`);
    this.name = "BackendError";
    this.path = path;
    this.status = status;
  }
}

/** GETs JSON from the backend, or null if it answers 404. Other failures throw. */
async function getJson<T>(path: string, options?: FetchOptions): Promise<T | null> {
  const response = await fetch(`${backendUrl()}${path}`, options);
  if (response.ok) return (await response.json()) as T;
  // Read the body, so that the connection can be reused.
  await response.text();
  if (response.status === 404) return null;
  throw new BackendError(path, response.status);
}

/** Like `getJson`, for resources that always exist: a 404 throws too. */
async function requireJson<T>(path: string, options?: FetchOptions): Promise<T> {
  const value = await getJson<T>(path, options);
  if (value === null) throw new BackendError(path, 404);
  return value;
}

export type ProductId = number | string;

/** Null if there is no such product: call `notFound()`. */
export function fetchProduct(id: ProductId, options?: FetchOptions): Promise<Product | null> {
  return getJson(`/products/${encodeURIComponent(id)}`, options);
}

export function fetchReviews(
  id: ProductId,
  options?: FetchOptions,
): Promise<ProductReviews | null> {
  return getJson(`/products/${encodeURIComponent(id)}/reviews`, options);
}

export function fetchRelated(
  id: ProductId,
  options?: FetchOptions,
): Promise<RelatedProducts | null> {
  return getJson(`/products/${encodeURIComponent(id)}/related`, options);
}

export function fetchCategory(
  slug: string,
  query: { page?: number; sort?: ListingSort | (string & {}) } = {},
  options?: FetchOptions,
): Promise<CategoryListing | null> {
  const { page = 1, sort = "featured" } = query;
  const search = new URLSearchParams({ page: String(page), sort });
  return getJson(`/category/${encodeURIComponent(slug)}?${search}`, options);
}

export function fetchUser(id: number | string, options?: FetchOptions): Promise<User | null> {
  return getJson(`/user/${encodeURIComponent(id)}`, options);
}

export function fetchWidget(name: WidgetName, options?: FetchOptions): Promise<Widget> {
  return requireJson(`/widget/${name}`, options);
}

export function fetchArticle(slug: string, options?: FetchOptions): Promise<Article | null> {
  return getJson(`/cms/${encodeURIComponent(slug)}`, options);
}

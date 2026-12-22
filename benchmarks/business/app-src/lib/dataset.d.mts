import type {
  Article,
  Category,
  CategoryListing,
  CategorySlug,
  ListingSort,
  OrderRow,
  Product,
  ProductReviews,
  ProductSummary,
  RelatedProducts,
  User,
  Widget,
  WidgetName,
} from "./types";

export const PRODUCT_COUNT: 2000;
export const REVIEWS_PER_PRODUCT: 20;
export const RELATED_PER_PRODUCT: 8;
export const PAGE_SIZE: 48;
export const USER_COUNT: 10_000;
export const CATEGORY_SLUGS: readonly CategorySlug[];
export const CATEGORIES: readonly Category[];
export const LISTING_SORTS: readonly ListingSort[];
export const WIDGET_NAMES: readonly WidgetName[];

/** All 2,000 products, in order of id. Built on first use and kept: do not mutate it. */
export function getProducts(): ProductSummary[];
/** Lookups return undefined for an id, slug or name that does not exist. */
export function getProductSummary(id: number): ProductSummary | undefined;
export function getProduct(id: number): Product | undefined;
export function getReviews(productId: number): ProductReviews | undefined;
export function getRelated(productId: number): RelatedProducts | undefined;
/** `page` is clamped to the pages that exist; an unknown `sort` means "featured". */
export function getCategoryListing(
  slug: string,
  options?: { page?: number; sort?: string },
): CategoryListing | undefined;
export function getUser(id: number): User | undefined;
export function getWidget(name: string): Widget | undefined;
/** The order row with this id (from 1). Generated on every call, for the CSV export. */
export function makeOrderRow(id: number): OrderRow;
/** The `count` newest orders. Kept after the first call, for the admin table. */
export function getOrderRows(count: number): OrderRow[];
/** Any slug has an article. */
export function getArticle(slug: string): Article;

/** Shapes of the mock upstream's JSON and of the local dataset. Money is in integer cents. */

export type CategorySlug =
  | "shoes"
  | "jackets"
  | "backpacks"
  | "headphones"
  | "watches"
  | "cookware"
  | "lamps"
  | "bikes";

export type Category = {
  slug: CategorySlug;
  name: string;
  description: string;
};

export type Badge = "new" | "sale" | "bestseller" | "low-stock";

/** One product as list pages and search results show it (~400 bytes of JSON). */
export type ProductSummary = {
  id: number;
  slug: string;
  sku: string;
  name: string;
  brand: string;
  category: CategorySlug;
  priceCents: number;
  /** The price before a discount, or null when the product is not on sale. */
  compareAtCents: number | null;
  currency: "USD";
  rating: number;
  reviewCount: number;
  stock: number;
  badge: Badge | null;
  colors: string[];
  image: string;
  /** ISO 8601, UTC. */
  createdAt: string;
};

export type ProductVariant = {
  sku: string;
  color: string;
  size: string;
  priceCents: number;
  stock: number;
};

/** GET /products/:id (~2 KB of JSON). */
export type Product = ProductSummary & {
  description: string;
  highlights: string[];
  specs: { label: string; value: string }[];
  variants: ProductVariant[];
  shipping: { freeOverCents: number; estimate: string; returnsDays: number };
};

/** One item of GET /products/:id/reviews (~300 bytes of JSON). */
export type Review = {
  id: number;
  productId: number;
  author: string;
  rating: number;
  title: string;
  body: string;
  verified: boolean;
  helpful: number;
  createdAt: string;
};

export type ProductReviews = {
  productId: number;
  average: number;
  total: number;
  /** How many reviews gave 5, 4, 3, 2 and 1 stars, in that order. */
  histogram: [number, number, number, number, number];
  items: Review[];
};

export type RelatedProducts = {
  productId: number;
  items: (ProductSummary & { reason: string })[];
};

export type ListingSort = "featured" | "price" | "price-desc" | "rating" | "newest";

/** GET /category/:slug (~20 KB of JSON). */
export type CategoryListing = {
  category: Category;
  sort: ListingSort;
  page: number;
  pageSize: number;
  pageCount: number;
  total: number;
  facets: {
    brands: { name: string; count: number }[];
    colors: { name: string; count: number }[];
    priceCents: { min: number; max: number };
  };
  items: ProductSummary[];
};

/** GET /user/:id (~0.5 KB of JSON). */
export type User = {
  id: number;
  name: string;
  email: string;
  tier: "free" | "plus" | "pro";
  phone: string;
  memberSince: string;
  loyaltyPoints: number;
  address: { line1: string; city: string; region: string; postalCode: string; country: string };
  preferences: { newsletter: boolean; smsAlerts: boolean; currency: "USD"; language: string };
  recentOrderIds: number[];
};

export type WidgetName = "revenue" | "orders" | "traffic" | "alerts";

/** GET /widget/:name (~1 KB of JSON). */
export type Widget = {
  name: WidgetName;
  title: string;
  unit: string;
  value: number;
  previousValue: number;
  changePercent: number;
  series: { date: string; value: number }[];
  breakdown: { label: string; value: number }[];
};

/** A row of the admin table and of the CSV export. It has exactly eight columns. */
export type OrderRow = {
  id: number;
  customer: string;
  email: string;
  placedAt: string;
  items: number;
  totalCents: number;
  payment: "paid" | "pending" | "refunded" | "failed";
  fulfillment: "unfulfilled" | "packed" | "shipped" | "delivered" | "returned";
};

/** GET /cms/:slug (~12 KB of markdown with five fenced code blocks). */
export type Article = {
  slug: string;
  title: string;
  excerpt: string;
  author: { name: string; role: string };
  publishedAt: string;
  readingMinutes: number;
  tags: string[];
  markdown: string;
};

/** The session's user, as the JWT and the request header carry it. */
export type SessionUser = {
  id: number;
  email: string;
  name: string;
};

/** Rows of the Postgres database in backend/seed.sql. */
export type DbUserRow = {
  id: number;
  email: string;
  name: string;
  tier: User["tier"];
  city: string;
  created_at: Date;
};

export type DbOrderRow = {
  id: number;
  user_id: number;
  status: "pending" | "paid" | "shipped" | "delivered" | "refunded";
  total_cents: number;
  shipping_cents: number;
  currency: string;
  created_at: Date;
};

export type DbOrderItemRow = {
  id: number;
  order_id: number;
  product_id: number;
  product_name: string;
  sku: string;
  quantity: number;
  unit_price_cents: number;
};

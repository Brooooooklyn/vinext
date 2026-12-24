import { withDb } from "@/lib/db";
import type { DbOrderItemRow, DbOrderRow, DbUserRow } from "@/lib/types";

const ORDERS_PER_PAGE = 50;

const USER_SQL = `
  SELECT id, email, name, tier, city, created_at
  FROM users
  WHERE id = $1`;

/** One row per item. The subquery applies the limit to orders instead of items. */
const ORDERS_SQL = `
  SELECT o.id, o.status, o.total_cents, o.shipping_cents, o.created_at,
         i.id AS item_id, i.product_id, i.product_name, i.sku, i.quantity, i.unit_price_cents
  FROM (
    SELECT id, status, total_cents, shipping_cents, created_at
    FROM orders
    WHERE user_id = $1
    ORDER BY created_at DESC
    LIMIT $2
  ) AS o
  JOIN order_items AS i ON i.order_id = o.id
  ORDER BY o.created_at DESC, i.id`;

/** The casts make the driver return numbers: it returns bigint and numeric values as strings. */
const TOTALS_SQL = `
  SELECT count(*)::int AS order_count,
         count(*) FILTER (WHERE status IN ('pending', 'paid'))::int AS open_count,
         coalesce(sum(total_cents) FILTER (WHERE status <> 'refunded'), 0)::float8 AS spent_cents
  FROM orders
  WHERE user_id = $1`;

type OrderItem = Omit<DbOrderItemRow, "order_id">;
export type Order = Omit<DbOrderRow, "user_id" | "currency"> & { items: OrderItem[] };
export type OrderTotals = { order_count: number; open_count: number; spent_cents: number };

type JoinedRow = Omit<Order, "items"> & Omit<OrderItem, "id"> & { item_id: number };

/** The customer, their latest orders with items, and their totals. Null if there is no such user. */
export async function loadOrders(userId: number) {
  const [[user], rows, [totals]] = await withDb((query) =>
    Promise.all([
      query<DbUserRow>(USER_SQL, [userId]),
      query<JoinedRow>(ORDERS_SQL, [userId, ORDERS_PER_PAGE]),
      query<OrderTotals>(TOTALS_SQL, [userId]),
    ]),
  );
  return user && totals ? { user, orders: groupByOrder(rows), totals } : null;
}

function groupByOrder(rows: JoinedRow[]): Order[] {
  const orders = new Map<number, Order>();
  for (const row of rows) {
    let order = orders.get(row.id);
    if (!order) {
      const { id, status, total_cents, shipping_cents, created_at } = row;
      order = { id, status, total_cents, shipping_cents, created_at, items: [] };
      orders.set(id, order);
    }
    const { item_id, product_id, product_name, sku, quantity, unit_price_cents } = row;
    order.items.push({ id: item_id, product_id, product_name, sku, quantity, unit_price_cents });
  }
  return [...orders.values()];
}

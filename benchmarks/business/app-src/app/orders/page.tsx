import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { formatCents, formatCount, formatDate, formatLabel } from "@/components/admin/format";
import { OrderCard } from "@/components/content/OrderCard";
import "@/components/admin/status.css";
import "@/components/content/content.css";
import { DEMO_USER } from "@/lib/auth";
import { loadOrders } from "./load-orders";

export const metadata: Metadata = { title: "Your orders" };

// The orders of one customer: never prerender or cache this page.
export const dynamic = "force-dynamic";

export default async function OrdersPage() {
  const result = await loadOrders(DEMO_USER.id);
  if (!result) notFound();
  const { user, orders, totals } = result;

  return (
    <div className="container page content" data-testid="orders-page">
      <header className="page-header">
        <h1>Your orders</h1>
        <p>
          {user.name} from {user.city}, {formatLabel(user.tier)} customer since{" "}
          {formatDate(user.created_at)}
        </p>
      </header>
      <dl className="facts" data-testid="order-totals">
        <div>
          <dt>Orders</dt>
          <dd>{formatCount(totals.order_count)}</dd>
        </div>
        <div>
          <dt>Open orders</dt>
          <dd>{formatCount(totals.open_count)}</dd>
        </div>
        <div>
          <dt>Total spent</dt>
          <dd>{formatCents(totals.spent_cents)}</dd>
        </div>
      </dl>
      <ol className="order-list">
        {orders.map((order) => (
          <li key={order.id}>
            <OrderCard order={order} />
          </li>
        ))}
      </ol>
    </div>
  );
}

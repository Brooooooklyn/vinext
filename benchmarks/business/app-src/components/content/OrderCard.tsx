import Link from "next/link";
import type { Order } from "@/app/orders/load-orders";
import { formatCents, formatDate } from "@/components/admin/format";
import { StatusBadge } from "@/components/admin/StatusBadge";

export function OrderCard({ order }: { order: Order }) {
  return (
    <article className="order-card" data-testid="order-card">
      <header>
        <h2>Order #{order.id}</h2>
        <time dateTime={order.created_at.toISOString()}>{formatDate(order.created_at)}</time>
        <StatusBadge status={order.status} />
        <strong>{formatCents(order.total_cents)}</strong>
      </header>
      <ul>
        {order.items.map((item) => (
          <li key={item.id}>
            <Link href={`/products/${item.product_id}`}>{item.product_name}</Link>
            <span className="order-sku">{item.sku}</span>
            <span>
              {item.quantity} × {formatCents(item.unit_price_cents)}
            </span>
          </li>
        ))}
      </ul>
      <p className="order-shipping">
        {order.shipping_cents === 0
          ? "Free shipping"
          : `Includes ${formatCents(order.shipping_cents)} for shipping`}
      </p>
    </article>
  );
}

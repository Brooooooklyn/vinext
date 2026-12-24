import type { OrderRow } from "@/lib/types";
import { formatCents, formatCount, formatDateTime } from "./format";
import { StatusBadge } from "./StatusBadge";

export function OrdersTable({ orders }: { orders: OrderRow[] }) {
  const items = orders.reduce((sum, order) => sum + order.items, 0);
  const totalCents = orders.reduce((sum, order) => sum + order.totalCents, 0);

  return (
    <div className="admin-table-scroll">
      <table className="admin-table" data-testid="orders-table">
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Customer</th>
            <th scope="col">Email</th>
            <th scope="col">Placed (UTC)</th>
            <th scope="col" className="numeric">
              Items
            </th>
            <th scope="col" className="numeric">
              Total
            </th>
            <th scope="col">Payment</th>
            <th scope="col">Fulfillment</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id} data-testid="order-row">
              <th scope="row">#{order.id}</th>
              <td>{order.customer}</td>
              <td>
                <a href={`mailto:${order.email}`}>{order.email}</a>
              </td>
              <td>
                <time dateTime={order.placedAt}>{formatDateTime(order.placedAt)}</time>
              </td>
              <td className="numeric">{order.items}</td>
              <td className="numeric">{formatCents(order.totalCents)}</td>
              <td>
                <StatusBadge status={order.payment} />
              </td>
              <td>
                <StatusBadge status={order.fulfillment} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={4}>
              {formatCount(orders.length)} orders
            </th>
            <td className="numeric">{formatCount(items)}</td>
            <td className="numeric">{formatCents(totalCents)}</td>
            <td colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

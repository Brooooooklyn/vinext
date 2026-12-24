import type { Metadata } from "next";
import { AdminShell } from "@/components/admin/AdminShell";
import { OrdersTable } from "@/components/admin/OrdersTable";
import { OrdersToolbar } from "@/components/admin/OrdersToolbar";
import { getOrderRows, type OrderRow } from "@/lib/data";

export const metadata: Metadata = {
  title: "Orders",
  robots: { index: false },
};

const DEFAULT_ROWS = 100;
const MAX_ROWS = 2000;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminOrdersPage({ searchParams }: { searchParams: SearchParams }) {
  const search = await searchParams;
  const rows = parseRows(search.rows);
  const payment = parsePayment(search.payment);

  const newest = getOrderRows(rows);
  const orders = payment ? newest.filter((order) => order.payment === payment) : newest;

  return (
    <AdminShell
      title="Orders"
      description="The newest orders of all sales channels."
      actions={<OrdersToolbar rows={rows} payment={payment} />}
      testId="admin-orders-page"
    >
      <OrdersTable orders={orders} />
    </AdminShell>
  );
}

function parseRows(value: string | string[] | undefined): number {
  const rows = Number(value ?? DEFAULT_ROWS);
  return Number.isInteger(rows) && rows > 0 ? Math.min(rows, MAX_ROWS) : DEFAULT_ROWS;
}

function parsePayment(value: string | string[] | undefined): OrderRow["payment"] | null {
  return value === "paid" || value === "pending" || value === "refunded" || value === "failed"
    ? value
    : null;
}

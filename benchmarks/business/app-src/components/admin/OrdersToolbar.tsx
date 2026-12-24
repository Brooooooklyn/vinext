"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { OrderRow } from "@/lib/types";
import { formatLabel } from "./format";

const ROW_COUNTS = [100, 250, 500, 1000];
const PAYMENTS: OrderRow["payment"][] = ["paid", "pending", "refunded", "failed"];

/** Filters live in the URL, so the server renders the filtered table and links can be shared. */
export function OrdersToolbar({
  rows,
  payment,
}: {
  rows: number;
  payment: OrderRow["payment"] | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function show(next: { rows?: number; payment?: string | null }) {
    const search = new URLSearchParams({ rows: String(next.rows ?? rows) });
    const nextPayment = next.payment === undefined ? payment : next.payment;
    if (nextPayment) search.set("payment", nextPayment);
    startTransition(() => router.push(`/admin/orders?${search}`));
  }

  return (
    <div className="admin-toolbar" aria-busy={isPending} data-testid="orders-toolbar">
      <label className="field">
        <span>Payment</span>
        <select
          className="select"
          value={payment ?? ""}
          onChange={(event) => show({ payment: event.target.value || null })}
        >
          <option value="">All</option>
          {PAYMENTS.map((value) => (
            <option key={value} value={value}>
              {formatLabel(value)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Newest</span>
        <select
          className="select"
          value={rows}
          onChange={(event) => show({ rows: Number(event.target.value) })}
        >
          {ROW_COUNTS.includes(rows) ? null : <option value={rows}>{rows}</option>}
          {ROW_COUNTS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      <a className="button button-quiet" href="/api/export?rows=20000" download>
        Export CSV
      </a>
    </div>
  );
}

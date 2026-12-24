import type { NextRequest } from "next/server";
import { makeOrderRow } from "@/lib/data";

export const dynamic = "force-dynamic";

const CHUNK_ROWS = 500;
const MAX_ROWS = 100_000;
const HEADER = "Order,Customer,Email,Placed at,Items,Total (USD),Payment,Fulfillment\n";

/** Quotes a value if it needs it (RFC 4180). */
function field(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function toLine(id: number): string {
  const row = makeOrderRow(id);
  return (
    `${row.id},${field(row.customer)},${field(row.email)},${row.placedAt},${row.items},` +
    `${(row.totalCents / 100).toFixed(2)},${row.payment},${row.fulfillment}\n`
  );
}

/** Exports orders as CSV. Rows are made as the client reads them, so memory use stays flat. */
export function GET(request: NextRequest) {
  const requested = Number.parseInt(request.nextUrl.searchParams.get("rows") ?? "1000", 10);
  const rows = Math.min(Math.max(Number.isNaN(requested) ? 1000 : requested, 0), MAX_ROWS);
  const encoder = new TextEncoder();
  let next = 1;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(HEADER));
    },
    pull(controller) {
      let text = "";
      const end = Math.min(next + CHUNK_ROWS, rows + 1);
      while (next < end) text += toLine(next++);
      if (text) controller.enqueue(encoder.encode(text));
      if (next > rows) controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="orders.csv"',
      "Cache-Control": "no-store",
    },
  });
}

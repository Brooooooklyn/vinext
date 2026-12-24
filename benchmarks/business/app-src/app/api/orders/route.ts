import { NextResponse, type NextRequest } from "next/server";
import { orderSchema, priceOrder } from "@/lib/checkout";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => undefined);
  const parsed = orderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_order",
        problems: parsed.error.issues.map(({ path, message }) => ({
          path: path.join("."),
          message,
        })),
      },
      { status: 400 },
    );
  }

  const order = parsed.data;
  const priced = priceOrder(order);
  if ("problems" in priced) {
    return NextResponse.json({ error: "order_refused", ...priced }, { status: 422 });
  }

  const id = crypto.randomUUID();
  return NextResponse.json(
    {
      id,
      status: order.payment.method === "card" ? "paid" : "awaiting_payment",
      currency: "USD",
      customer: order.customer,
      shippingAddress: order.shippingAddress,
      shippingMethod: order.shippingMethod,
      lines: priced.lines,
      totals: priced.totals,
      createdAt: new Date().toISOString(),
    },
    { status: 201, headers: { Location: `/api/orders/${id}` } },
  );
}

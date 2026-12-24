import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { webhookSecret } from "@/lib/env";

export const dynamic = "force-dynamic";

const SIGNATURE_HEADER = "x-webhook-signature";

type PaymentEvent = {
  id: string;
  type: string;
  data: {
    object: {
      id: string;
      amountCents: number;
      currency: string;
      metadata: { orderId: string };
    };
  };
};

/** `sha256=` and the hex HMAC-SHA256 of the body, in the header of the same name. */
function isSigned(body: string, signature: string | null): boolean {
  if (!signature) return false;
  const expected = Buffer.from(
    `sha256=${createHmac("sha256", webhookSecret()).update(body, "utf8").digest("hex")}`,
  );
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function POST(request: NextRequest) {
  // The signature covers the exact text, so check it before parsing.
  const body = await request.text();
  if (!isSigned(body, request.headers.get(SIGNATURE_HEADER))) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  let event: PaymentEvent;
  try {
    event = JSON.parse(body) as PaymentEvent;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const payment = event.data.object;
  switch (event.type) {
    case "payment.succeeded":
    case "payment.failed":
    case "payment.refunded":
      return NextResponse.json({
        received: true,
        eventId: event.id,
        type: event.type,
        orderId: payment.metadata.orderId,
        amountCents: payment.amountCents,
        currency: payment.currency,
      });
    default:
      // Unknown types are acknowledged, or the sender would retry them.
      return NextResponse.json({ received: true, eventId: event.id, ignored: true });
  }
}

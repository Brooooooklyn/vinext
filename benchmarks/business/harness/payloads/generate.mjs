#!/usr/bin/env node
// Writes the request bodies in this directory. They are fixed: the same input gives the same bytes.
//
//   node harness/payloads/generate.mjs
//
//   order.json              POST /api/orders              application/json
//   webhook.json            POST /api/webhooks/payment    application/json
//   webhook.headers.json    its headers, with the signature for the default WEBHOOK_SECRET, or for
//                           the one in the environment
//   login.json              POST /api/login               application/json
//   upload.bin              POST /api/upload              one file of 1 MiB in the field `file`
//   upload.headers.json     its headers, with the multipart boundary
import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getProduct, getUser } from "../../app-src/lib/dataset.mjs";
import { webhookSecret } from "../../app-src/lib/env.ts";

// As in app-src/lib/auth.ts, which only a project with its dependencies can import.
const DEMO_USER = { id: 42, email: "demo@example.com", name: "Dana Demo" };
const DEMO_PASSWORD = "correct-horse-battery-staple";

const write = (name, content) => {
  fs.writeFileSync(path.join(import.meta.dirname, name), content);
  console.log(`${name}: ${Buffer.byteLength(content)} bytes`);
};
const writeHeaders = (name, headers) => write(name, `${JSON.stringify(headers, null, 2)}\n`);

// --- Order ----------------------------------------------------------------------------------

/** Lines of an order: products that exist and are in stock, at their current price. */
const lines = [42, 257, 610, 981, 1204, 1779, 1842].map((id, index) => {
  const { name, brand, category, image, variants } = getProduct(id);
  const quantity = 1 + (index % 3);
  const { sku, color, size, priceCents } = variants.find(({ stock }) => stock >= quantity);
  return { id, name, brand, category, image, sku, color, size, quantity, priceCents };
});

const user = getUser(DEMO_USER.id);
const address = { name: DEMO_USER.name, ...user.address };

write(
  "order.json",
  JSON.stringify({
    customer: { email: DEMO_USER.email, name: DEMO_USER.name, phone: user.phone },
    shippingAddress: { ...address, line2: "Unit 4B, ring twice" },
    billingAddress: address,
    items: lines.map(({ id, sku, color, size, quantity, priceCents }) => ({
      productId: id,
      sku,
      color,
      size,
      quantity,
      unitPriceCents: priceCents,
    })),
    shippingMethod: "express",
    couponCode: "welcome10",
    payment: { method: "card", token: "tok_1Qf8ZkLkdIwHu7ixUmZ3aPbC" },
    giftMessage:
      "Happy birthday, Sam! These should keep you going until the snow melts. See you on the " +
      "trail in March. With love from all of us in the office.",
    acceptsMarketing: false,
  }),
);

// --- Webhook --------------------------------------------------------------------------------

const charges = lines.map(({ id, priceCents, ...line }) => {
  const amountCents = priceCents * line.quantity;
  const taxCents = Math.round(amountCents * 0.0475);
  return { productId: id, ...line, unitPriceCents: priceCents, amountCents, taxCents };
});
const amountCents = charges.reduce((sum, line) => sum + line.amountCents + line.taxCents, 0);

/** The customer's note varies in length in real events. Here it fills the body to 4,096 bytes. */
const event = (note) =>
  JSON.stringify({
    id: "evt_3Qf8ZkLkdIwHu7ix1bXyTn0A",
    type: "payment.succeeded",
    apiVersion: "2026-10-01",
    createdAt: "2026-11-30T12:00:00.000Z",
    livemode: false,
    data: {
      object: {
        id: "pay_3Qf8ZkLkdIwHu7ix1mQw8sRe",
        object: "payment",
        status: "succeeded",
        amountCents,
        amountRefundedCents: 0,
        currency: "USD",
        description: "Order 100042 at Northwind Supply",
        customer: { id: "cus_R8yXo2Vd0kq", name: DEMO_USER.name, email: DEMO_USER.email },
        billingDetails: { ...address, phone: user.phone },
        paymentMethod: {
          type: "card",
          card: {
            brand: "visa",
            last4: "4242",
            expMonth: 8,
            expYear: 2029,
            country: "US",
            funding: "credit",
            checks: { cvc: "pass", line1: "pass", postalCode: "pass" },
          },
        },
        lines: charges,
        timeline: [
          ["checkout.started", "Checkout opened from the cart page"],
          ["address.verified", "The billing address matches the card"],
          ["coupon.applied", "WELCOME10 takes 10% off the items"],
          ["threeds.completed", "The bank approved the payment without a challenge"],
          ["payment.authorized", "The card was authorized for the full amount"],
          ["payment.captured", "The payment was captured"],
        ].map(([type, message], index) => ({
          type,
          message,
          at: new Date(Date.UTC(2026, 10, 30, 11, 58, index * 21)).toISOString(),
        })),
        risk: { level: "normal", score: 17, rules: ["ip_country_match", "avs_match"] },
        metadata: { orderId: "100042", channel: "web", campaign: "winter-2026", note },
      },
    },
    request: { id: "req_9sLw2aPq7ZrT1x", idempotencyKey: "0c6f2a0e-6d3b-4f0b-9a57-2f6a4a1c7d10" },
  });
const NOTE = "Customer asked for delivery after 5 pm and for a gift receipt in the parcel. ";
const missing = 4096 - Buffer.byteLength(event(""));
const webhook = event(NOTE.repeat(Math.ceil(missing / NOTE.length)).slice(0, missing));

write("webhook.json", webhook);
writeHeaders("webhook.headers.json", {
  "content-type": "application/json",
  "x-webhook-signature": `sha256=${createHmac("sha256", webhookSecret()).update(webhook).digest("hex")}`,
});

// --- Login ----------------------------------------------------------------------------------

write("login.json", JSON.stringify({ email: DEMO_USER.email, password: DEMO_PASSWORD }));

// --- Upload ---------------------------------------------------------------------------------

/** `length` bytes that do not compress, like the content of a photo. */
function noise(length) {
  const blocks = [];
  for (let size = 0, index = 0; size < length; size += 32, index++) {
    blocks.push(createHash("sha256").update(`photo ${index}`).digest());
  }
  return Buffer.concat(blocks).subarray(0, length);
}

const BOUNDARY = "----WebKitFormBoundary7MA4YWxkTrZu0gW1";
write(
  "upload.bin",
  Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\n` +
        'Content-Disposition: form-data; name="file"; filename="photo.jpg"\r\n' +
        "Content-Type: image/jpeg\r\n\r\n",
    ),
    noise(1024 * 1024),
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]),
);
writeHeaders("upload.headers.json", {
  "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
});

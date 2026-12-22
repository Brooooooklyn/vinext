import { z } from "zod";
import { getProductSummary } from "./data";

const address = z.object({
  name: z.string().trim().min(1).max(120),
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(100),
  region: z.string().trim().min(2).max(50),
  postalCode: z.string().regex(/^\d{5}(-\d{4})?$/, "Enter a ZIP code"),
  country: z.literal("US"),
});

export const orderSchema = z.object({
  customer: z.object({
    email: z.string().email(),
    name: z.string().trim().min(1).max(120),
    phone: z
      .string()
      .regex(/^\+?[\d\s().-]{7,20}$/, "Enter a phone number")
      .optional(),
  }),
  shippingAddress: address,
  billingAddress: address,
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        sku: z.string().min(1).max(40),
        color: z.string().min(1).max(40),
        size: z.string().min(1).max(20),
        quantity: z.number().int().min(1).max(20),
        /** What the customer saw. The order is refused if the price has changed since. */
        unitPriceCents: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(50),
  shippingMethod: z.enum(["standard", "express"]),
  couponCode: z
    .string()
    .trim()
    .transform((code) => code.toUpperCase())
    .optional(),
  payment: z.discriminatedUnion("method", [
    z.object({ method: z.literal("card"), token: z.string().startsWith("tok_") }),
    z.object({ method: z.literal("invoice"), purchaseOrder: z.string().min(1).max(40) }),
  ]),
  giftMessage: z.string().max(500).optional(),
  acceptsMarketing: z.boolean().default(false),
});

export type OrderInput = z.infer<typeof orderSchema>;

const COUPONS: Record<string, number | undefined> = { WELCOME10: 0.1, VIP20: 0.2 };
const TAX_RATES: Record<string, number | undefined> = {
  CA: 0.0725,
  CO: 0.029,
  GA: 0.04,
  IL: 0.0625,
  MA: 0.0625,
  NC: 0.0475,
  TX: 0.0625,
  WA: 0.065,
  WI: 0.05,
};
const FREE_SHIPPING_OVER_CENTS = 7500;
const SHIPPING_CENTS = { standard: 599, express: 1999 };

export type OrderLine = {
  productId: number;
  sku: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
};

export type OrderTotals = {
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
};

export type OrderProblem = {
  path: string;
  message: string;
};

/** Prices an order from the catalogue, or lists what is wrong with it. */
export function priceOrder(
  order: OrderInput,
): { lines: OrderLine[]; totals: OrderTotals } | { problems: OrderProblem[] } {
  const problems: OrderProblem[] = [];
  const lines: OrderLine[] = [];
  let subtotalCents = 0;

  for (const [index, item] of order.items.entries()) {
    const path = `items.${index}`;
    const product = getProductSummary(item.productId);
    if (!product || !item.sku.startsWith(product.sku)) {
      problems.push({ path, message: "This product does not exist" });
    } else if (product.priceCents !== item.unitPriceCents) {
      problems.push({ path, message: `The price is now ${product.priceCents} cents` });
    } else if (product.stock < item.quantity) {
      problems.push({ path, message: `Only ${product.stock} left` });
    } else {
      const lineTotalCents = product.priceCents * item.quantity;
      subtotalCents += lineTotalCents;
      lines.push({
        productId: product.id,
        sku: item.sku,
        name: product.name,
        quantity: item.quantity,
        unitPriceCents: product.priceCents,
        lineTotalCents,
      });
    }
  }

  const discount = order.couponCode === undefined ? 0 : COUPONS[order.couponCode];
  if (discount === undefined) {
    problems.push({ path: "couponCode", message: "This code is not valid" });
  }
  if (problems.length > 0 || discount === undefined) return { problems };

  const discountCents = Math.round(subtotalCents * discount);
  const netCents = subtotalCents - discountCents;
  const shippingCents =
    order.shippingMethod === "standard" && netCents >= FREE_SHIPPING_OVER_CENTS
      ? 0
      : SHIPPING_CENTS[order.shippingMethod];
  const taxCents = Math.round(netCents * (TAX_RATES[order.shippingAddress.region] ?? 0));
  return {
    lines,
    totals: {
      subtotalCents,
      discountCents,
      shippingCents,
      taxCents,
      totalCents: netCents + shippingCents + taxCents,
    },
  };
}

import type { NextApiRequest, NextApiResponse } from "next";
import { addItem } from "@/lib/add-to-cart";
import { type AddToCartResult, CART_COOKIE, CART_SECONDS } from "@/lib/cart";

/** What the Server Action in app/actions.ts does, for the Pages Router. */
export default function handler(
  request: NextApiRequest,
  response: NextApiResponse<AddToCartResult | { error: string }>,
) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    response.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const { result, cookie } = addItem(request.cookies[CART_COOKIE], request.body);
  if (cookie !== undefined) {
    response.setHeader(
      "Set-Cookie",
      `${CART_COOKIE}=${cookie}; Path=/; Max-Age=${CART_SECONDS}; SameSite=Lax`,
    );
  }
  response.status(result.ok ? 200 : 422).json(result);
}

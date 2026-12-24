import type { NextApiRequest, NextApiResponse } from "next";
import { parseSearch, searchProducts, type SearchResult } from "@/lib/search";

export default function handler(
  request: NextApiRequest,
  response: NextApiResponse<SearchResult | { error: string }>,
) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    response.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const query = parseSearch((name) => {
    const value = request.query[name];
    return Array.isArray(value) ? value[0] : value;
  });
  response.status(200).json(searchProducts(query));
}

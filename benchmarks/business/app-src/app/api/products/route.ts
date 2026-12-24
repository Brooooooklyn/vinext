import { NextResponse, type NextRequest } from "next/server";
import { parseSearch, searchProducts } from "@/lib/search";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  return NextResponse.json(searchProducts(parseSearch((name) => searchParams.get(name))));
}

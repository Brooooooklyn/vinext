import { NextResponse } from "next/server";
import {
  fetchArticle,
  fetchCategory,
  fetchProduct,
  fetchRelated,
  fetchUser,
  type FetchOptions,
} from "@/lib/backend";
import type { ProductSummary } from "@/lib/types";

export const dynamic = "force-dynamic";

const LIVE: FetchOptions = { cache: "no-store" };
const USER_ID = 42;
const HERO_ID = 42;

/** The fields that a product tile in the mobile app shows. */
function toTile({ id, name, brand, priceCents, compareAtCents, rating, image }: ProductSummary) {
  return { id, name, brand, priceCents, compareAtCents, rating, image };
}

/** The mobile app's home screen: five services in one answer. */
export async function GET() {
  const [user, hero, related, category, article] = await Promise.all([
    fetchUser(USER_ID, LIVE),
    fetchProduct(HERO_ID, LIVE),
    fetchRelated(HERO_ID, LIVE),
    fetchCategory("shoes", { sort: "newest" }, LIVE),
    fetchArticle("hello-world", LIVE),
  ]);

  return NextResponse.json({
    greeting: user && {
      name: user.name,
      tier: user.tier,
      loyaltyPoints: user.loyaltyPoints,
      city: user.address.city,
    },
    hero: hero && {
      ...toTile(hero),
      description: hero.description,
      highlights: hero.highlights,
      delivery: hero.shipping.estimate,
    },
    recommendations: related?.items.map((item) => ({ ...toTile(item), reason: item.reason })) ?? [],
    newArrivals: category && {
      title: category.category.name,
      total: category.total,
      items: category.items.slice(0, 12).map(toTile),
    },
    story: article && {
      slug: article.slug,
      title: article.title,
      excerpt: article.excerpt,
      author: article.author.name,
      readingMinutes: article.readingMinutes,
    },
  });
}

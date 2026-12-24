import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AddToCart } from "@/components/AddToCart";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { Filters } from "@/components/Filters";
import { Pagination } from "@/components/Pagination";
import { ProductCard } from "@/components/ProductCard";
import { fetchCategory } from "@/lib/backend";

type Search = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Search> };

/** Equal GETs of one render are sent once, so the metadata and the page share this request. */
async function loadListing({ params, searchParams }: Props) {
  const [{ slug }, search] = await Promise.all([params, searchParams]);
  const [sort] = toList(search.sort);
  const page = Number(toList(search.page)[0]);
  return fetchCategory(
    slug,
    { page: Number.isInteger(page) && page > 0 ? page : 1, sort },
    { cache: "no-store" },
  );
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const listing = await loadListing(props);
  if (!listing) return { title: "Category not found" };
  const { category, page } = listing;
  return {
    title: page === 1 ? category.name : `${category.name}, page ${page}`,
    description: category.description,
  };
}

export default async function CategoryPage(props: Props) {
  const listing = await loadListing(props);
  if (!listing) notFound();
  const { category, facets, items, page, pageCount, sort, total } = listing;

  // The catalog only sorts and pages, so the facets narrow down the page that it returned.
  const search = await props.searchParams;
  const brands = toList(search.brand);
  const colors = toList(search.color);
  const visible = items.filter(
    (item) =>
      (brands.length === 0 || brands.includes(item.brand)) &&
      (colors.length === 0 || item.colors.some((color) => colors.includes(color))),
  );

  return (
    <div className="container page" data-testid="listing-page">
      <Breadcrumbs parents={[{ href: "/", label: "Home" }]} current={category.name} />
      <header className="page-header">
        <h1>{category.name}</h1>
        <p className="muted">{category.description}</p>
      </header>
      <div className="listing">
        <Filters brands={facets.brands} colors={facets.colors} />
        <div>
          <p className="listing-summary" data-testid="listing-summary">
            {visible.length === items.length
              ? `${total} products, page ${page} of ${pageCount}`
              : `${visible.length} of the ${items.length} products on page ${page} match`}
          </p>
          <ul className="product-grid">
            {visible.map((item) => (
              <li key={item.id}>
                <ProductCard
                  product={item}
                  action={<AddToCart sku={item.sku} name={item.name} disabled={item.stock === 0} />}
                />
              </li>
            ))}
          </ul>
          <Pagination
            page={page}
            pageCount={pageCount}
            toHref={(number) => `/category/${category.slug}?page=${number}&sort=${sort}`}
          />
        </div>
      </div>
    </div>
  );
}

function toList(value: string | string[] | undefined): string[] {
  return value === undefined ? [] : [value].flat();
}

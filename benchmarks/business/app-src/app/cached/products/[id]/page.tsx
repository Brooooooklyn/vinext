import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { BuyBox } from "@/components/BuyBox";
import { ProductView } from "@/components/ProductView";
import { SESSION_COOKIE, verifySession } from "@/lib/auth";
import type { FetchOptions } from "@/lib/backend";
import { loadProductMetadata, loadProductPage } from "@/lib/product-page";

type Props = { params: Promise<{ id: string }> };

/** The page is rendered for each customer, but its data may be five minutes old. */
const FETCH_OPTIONS: FetchOptions = { next: { revalidate: 300 } };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return loadProductMetadata((await params).id, FETCH_OPTIONS);
}

export default async function CachedProductPage({ params }: Props) {
  const { id } = await params;
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  const [data, customer] = await Promise.all([
    loadProductPage(id, FETCH_OPTIONS),
    verifySession(session),
  ]);
  if (!data) notFound();
  const { name, variants } = data.product;
  return (
    <ProductView
      {...data}
      customerName={customer?.name ?? null}
      buyBox={<BuyBox name={name} variants={variants} />}
    />
  );
}

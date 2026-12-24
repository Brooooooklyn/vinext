import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BuyBox } from "@/components/BuyBox";
import { ProductView } from "@/components/ProductView";
import { loadProductMetadata, loadProductPage } from "@/lib/product-page";

type Props = { params: Promise<{ id: string }> };

/** A flash sale: a page may be one second old, and is rendered again while it is being served. */
export const revalidate = 1;
export const dynamicParams = true;

/** No page is rendered at build time, but each is kept from its first visit. */
export function generateStaticParams(): { id: string }[] {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return loadProductMetadata((await params).id);
}

export default async function HotProductPage({ params }: Props) {
  const data = await loadProductPage((await params).id);
  if (!data) notFound();
  const { name, variants } = data.product;
  return <ProductView {...data} buyBox={<BuyBox name={name} variants={variants} />} />;
}

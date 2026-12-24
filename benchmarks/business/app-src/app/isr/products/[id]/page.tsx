import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BuyBox } from "@/components/BuyBox";
import { ProductView } from "@/components/ProductView";
import { loadProductMetadata, loadProductPage } from "@/lib/product-page";

type Props = { params: Promise<{ id: string }> };

export const revalidate = 3600;

/** The bestsellers are rendered at build time, other products on their first visit. */
export function generateStaticParams() {
  return Array.from({ length: 50 }, (_, index) => ({ id: String(index + 1) }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return loadProductMetadata((await params).id);
}

export default async function IsrProductPage({ params }: Props) {
  const data = await loadProductPage((await params).id);
  if (!data) notFound();
  const { name, variants } = data.product;
  return <ProductView {...data} buyBox={<BuyBox name={name} variants={variants} />} />;
}

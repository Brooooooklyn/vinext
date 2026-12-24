import type { GetServerSideProps } from "next";
import Head from "next/head";
import { BuyBox } from "@/components/legacy/BuyBox";
import { ProductView } from "@/components/ProductView";
import { SESSION_COOKIE, verifySession } from "@/lib/auth";
import { loadProductPage, type ProductPageData } from "@/lib/product-page";

type Props = ProductPageData & { customerName: string | null };

/** The data of app/products/[id]/page.tsx: live prices, and the name of the signed-in customer. */
export const getServerSideProps: GetServerSideProps<Props, { id: string }> = async ({
  params,
  req,
}) => {
  const [data, customer] = await Promise.all([
    loadProductPage(params?.id ?? "", { cache: "no-store" }),
    verifySession(req.cookies[SESSION_COOKIE]),
  ]);
  if (!data) return { notFound: true };
  return { props: { ...data, customerName: customer?.name ?? null } };
};

export default function LegacyProductPage({ customerName, ...data }: Props) {
  const { id, name, brand, description, highlights, image, variants } = data.product;
  const title = `${name} by ${brand}`;
  return (
    <>
      <Head>
        <title>{`${title} | Northwind Supply`}</title>
        <meta name="description" content={description.slice(0, 160)} />
        <link rel="canonical" href={`https://northwind.example/products/${id}`} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={highlights.join(". ")} />
        <meta property="og:image" content={`https://northwind.example${image}`} />
      </Head>
      <ProductView
        {...data}
        customerName={customerName}
        buyBox={<BuyBox name={name} variants={variants} />}
      />
    </>
  );
}

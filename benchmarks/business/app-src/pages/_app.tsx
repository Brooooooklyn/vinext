import type { AppProps } from "next/app";
import Head from "next/head";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import "@/styles/globals.css";

/** The page frame of app/layout.tsx, for the pages that have not moved to the App Router. */
export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#164434" />
      </Head>
      <SiteHeader />
      <main className="site-main" id="content">
        <Component {...pageProps} />
      </main>
      <SiteFooter />
    </>
  );
}

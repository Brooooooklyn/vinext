import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import "@/styles/globals.css";

const DESCRIPTION =
  "Shoes, jackets, backpacks, bikes and more, tested by our own team, with free returns for 60 days and repairs at the cost of the parts.";

export const metadata: Metadata = {
  metadataBase: new URL("https://northwind.example"),
  title: { default: "Northwind Supply: gear that lasts", template: "%s | Northwind Supply" },
  description: DESCRIPTION,
  openGraph: { type: "website", siteName: "Northwind Supply", description: DESCRIPTION },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#164434",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SiteHeader />
        <main className="site-main" id="content">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}

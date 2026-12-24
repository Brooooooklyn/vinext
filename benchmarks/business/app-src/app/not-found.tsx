import type { Metadata } from "next";
import Link from "next/link";
import "@/components/content/content.css";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="container page content not-found" data-testid="not-found-page">
      <header className="page-header">
        <p>404</p>
        <h1>We cannot find that page</h1>
        <p>It may have moved, or the product is no longer available.</p>
      </header>
      <ul>
        <li>
          <Link href="/">Home</Link>
        </li>
        <li>
          <Link href="/category/shoes">Shoes</Link>
        </li>
        <li>
          <Link href="/orders">Your orders</Link>
        </li>
      </ul>
    </div>
  );
}

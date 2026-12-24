import Link from "next/link";
import { CartBadge } from "./CartBadge";

const CATEGORIES = [
  { href: "/category/shoes", label: "Shoes" },
  { href: "/category/jackets", label: "Jackets" },
  { href: "/category/backpacks", label: "Backpacks" },
  { href: "/category/headphones", label: "Headphones" },
  { href: "/category/watches", label: "Watches" },
  { href: "/category/bikes", label: "Bikes" },
];

export function SiteHeader() {
  return (
    <>
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <p className="announcement">Free shipping over $75. Free returns for 60 days.</p>
      <header className="site-header" data-testid="site-header">
        <div className="container site-header-bar">
          <Link className="wordmark" href="/">
            Northwind Supply
          </Link>
          <nav className="site-nav" aria-label="Main">
            {CATEGORIES.map(({ href, label }) => (
              <Link key={href} href={href}>
                {label}
              </Link>
            ))}
            {/* The benchmark's client navigation clicks this link. */}
            <Link id="nav-listing" href="/category/shoes?page=2&sort=price">
              Shoe deals
            </Link>
            <Link href="/blog/hello-world">Journal</Link>
          </nav>
          <div className="header-actions">
            {/* Not prefetched: guests would only prefetch a redirect. */}
            <Link href="/account" prefetch={false}>
              Account
            </Link>
            <CartBadge />
          </div>
        </div>
      </header>
    </>
  );
}

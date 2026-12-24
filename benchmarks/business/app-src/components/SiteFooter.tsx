import Link from "next/link";

const COLUMNS = [
  {
    title: "Shop",
    links: [
      { href: "/category/shoes?sort=newest", label: "New shoes" },
      { href: "/category/cookware", label: "Cookware" },
      { href: "/category/lamps", label: "Lamps" },
      { href: "/category/bikes?sort=rating", label: "Best rated bikes" },
    ],
  },
  {
    title: "Help",
    links: [
      { href: "/#faq", label: "Questions and answers" },
      { href: "/#membership", label: "Membership" },
      { href: "/orders", label: "Your orders" },
      { href: "/account", label: "Your account" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/blog/hello-world", label: "Journal" },
      { href: "/dashboard", label: "Staff dashboard" },
      { href: "/admin/orders", label: "Staff orders" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="site-footer" data-testid="site-footer">
      <div className="container site-footer-columns">
        <div>
          <p className="wordmark">Northwind Supply</p>
          <p className="muted">
            Gear for the way to work and the way out of town. We test it, we sell it, and we repair
            it when it breaks.
          </p>
        </div>
        {COLUMNS.map(({ title, links }) => (
          <nav key={title} aria-label={title}>
            <h3>{title}</h3>
            <ul>
              {links.map(({ href, label }) => (
                <li key={href}>
                  <Link href={href} prefetch={false}>
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <p className="container site-footer-legal">
        © 2026 Northwind Supply. A demo store: nothing here is for sale.
      </p>
    </footer>
  );
}

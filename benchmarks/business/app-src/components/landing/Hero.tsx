import Image from "next/image";
import Link from "next/link";
import { CATEGORIES } from "@/lib/data";

export function Hero() {
  return (
    <section className="hero" data-testid="hero">
      <div className="container hero-inner">
        <div>
          <h1>Gear that lasts, repaired when it does not</h1>
          <p className="hero-lead">
            Shoes, jackets, bikes and pans that our own team has used for months. Buy it once, use
            it for years, and send it to our workshop when something gives.
          </p>
          <div className="hero-actions">
            <Link className="button" href="/category/shoes?sort=newest">
              See what is new
            </Link>
            <Link className="button button-quiet" href="/products/42">
              This week&apos;s favorite
            </Link>
          </div>
        </div>
        <ul className="category-tiles">
          {CATEGORIES.map(({ slug, name }) => (
            <li key={slug}>
              <Link href={`/category/${slug}`}>
                <Image src={`/images/products/${slug}.svg`} alt="" width={160} height={160} />
                {name}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

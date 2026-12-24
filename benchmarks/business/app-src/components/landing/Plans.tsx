import Link from "next/link";
import { PLANS } from "./content";

export function Plans() {
  return (
    <section className="container section" id="membership" aria-labelledby="membership-heading">
      <h2 id="membership-heading">Membership</h2>
      <p className="section-intro">
        An account is free. A membership pays for itself with the third parcel, and you can cancel
        it at any time.
      </p>
      <div className="plans">
        {PLANS.map(({ name, priceDollars, summary, benefits, isFeatured }) => (
          <article
            className={isFeatured ? "card plan-featured" : "card"}
            key={name}
            data-testid="plan"
          >
            <h3>
              {name} {isFeatured ? <span className="badge">Most popular</span> : null}
            </h3>
            <p className="plan-price">
              ${priceDollars} <small>a year</small>
            </p>
            <p className="muted">{summary}</p>
            <ul className="checklist">
              {benefits.map((benefit) => (
                <li key={benefit}>{benefit}</li>
              ))}
            </ul>
            <Link
              className={isFeatured ? "button" : "button button-quiet"}
              href="/login"
              prefetch={false}
            >
              Choose {name}
            </Link>
          </article>
        ))}
      </div>
    </section>
  );
}

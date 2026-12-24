import { FEATURES } from "./content";

export function FeatureGrid() {
  return (
    <section className="container section" aria-labelledby="features-heading">
      <h2 id="features-heading">What you get besides the product</h2>
      <p className="section-intro">
        Every store sells backpacks. These twelve promises are the reason why three out of four
        customers come back to this one.
      </p>
      <ul className="feature-grid">
        {FEATURES.map(({ title, body, icon }) => (
          <li className="feature" key={title} data-testid="feature">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d={icon} />
            </svg>
            <h3>{title}</h3>
            <p>{body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

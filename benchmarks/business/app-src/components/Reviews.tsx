import { formatCount, formatDate } from "@/components/admin/format";
import type { ProductReviews, Review } from "@/lib/types";
import { Rating } from "./Rating";

export function Reviews({ reviews }: { reviews: ProductReviews }) {
  return (
    <section aria-labelledby="reviews-heading" data-testid="reviews">
      <h2 id="reviews-heading">Customer reviews</h2>
      <div className="reviews-summary">
        <div>
          <p className="reviews-average">{reviews.average.toFixed(1)}</p>
          <Rating value={reviews.average} />
          <p className="muted">{formatCount(reviews.total)} ratings</p>
        </div>
        <ul className="histogram">
          {reviews.histogram.map((count, index) => {
            const stars = 5 - index;
            return (
              <li key={stars}>
                <span>
                  {stars} {stars === 1 ? "star" : "stars"}
                </span>
                <meter value={count} max={reviews.total} aria-label={`${stars} stars`} />
                <span className="numeric">{formatCount(count)}</span>
              </li>
            );
          })}
        </ul>
      </div>
      <ul className="review-list">
        {reviews.items.map((review) => (
          <li key={review.id}>
            <ReviewCard review={review} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReviewCard({ review }: { review: Review }) {
  return (
    <article className="card review" data-testid="review">
      <Rating value={review.rating} />
      <h3>{review.title}</h3>
      <p>{review.body}</p>
      <footer>
        {review.author}, <time dateTime={review.createdAt}>{formatDate(review.createdAt)}</time>
        {review.verified ? ", verified purchase" : null}
        {review.helpful > 0 ? `, helpful to ${formatCount(review.helpful)}` : null}
      </footer>
    </article>
  );
}

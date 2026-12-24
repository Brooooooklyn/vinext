import type { CSSProperties } from "react";
import { formatCount } from "@/components/admin/format";

/** Stars filled to a fraction of a star, and the number of reviews if it is given. */
export function Rating({ value, count }: { value: number; count?: number }) {
  const style = { "--filled": `${value * 20}%` } as CSSProperties;
  return (
    <span className="rating" data-testid="rating">
      <span className="stars" style={style} role="img" aria-label={`${value} out of 5 stars`}>
        ★★★★★
      </span>
      {count === undefined ? null : <span>({formatCount(count)})</span>}
    </span>
  );
}

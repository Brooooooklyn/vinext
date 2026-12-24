import { formatCents } from "@/components/admin/format";

type Props = {
  cents: number;
  /** The price before a discount. */
  compareAtCents?: number | null;
};

export function Price({ cents, compareAtCents }: Props) {
  if (!compareAtCents) {
    return (
      <p className="price" data-testid="price">
        {formatCents(cents)}
      </p>
    );
  }
  return (
    <p className="price price-sale" data-testid="price">
      <span className="visually-hidden">Sale price </span>
      <ins>{formatCents(cents)}</ins>
      <span className="visually-hidden"> Regular price </span>
      <del>{formatCents(compareAtCents)}</del>
    </p>
  );
}

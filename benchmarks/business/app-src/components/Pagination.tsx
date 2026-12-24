import Link from "next/link";

type Props = {
  page: number;
  pageCount: number;
  /** The address of another page. */
  toHref: (page: number) => string;
};

export function Pagination({ page, pageCount, toHref }: Props) {
  if (pageCount === 1) return null;
  const pages = Array.from({ length: pageCount }, (_, index) => index + 1);
  return (
    <nav className="pagination" aria-label="Pages" data-testid="pagination">
      {page > 1 ? <Link href={toHref(page - 1)}>Previous</Link> : null}
      {pages.map((number) => (
        <Link
          key={number}
          href={toHref(number)}
          aria-label={`Page ${number}`}
          aria-current={number === page ? "page" : undefined}
        >
          {number}
        </Link>
      ))}
      {page < pageCount ? <Link href={toHref(page + 1)}>Next</Link> : null}
    </nav>
  );
}

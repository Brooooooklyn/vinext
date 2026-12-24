import Link from "next/link";

type Props = {
  /** The pages above this one, from the top. */
  parents: { href: string; label: string }[];
  current: string;
};

export function Breadcrumbs({ parents, current }: Props) {
  return (
    <nav aria-label="Breadcrumbs">
      <ol className="breadcrumbs">
        {parents.map(({ href, label }) => (
          <li key={href}>
            <Link href={href}>{label}</Link>
          </li>
        ))}
        <li aria-current="page">{current}</li>
      </ol>
    </nav>
  );
}

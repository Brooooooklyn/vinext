"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import type { CategoryListing, ListingSort } from "@/lib/types";

const SORT_LABELS: Record<ListingSort, string> = {
  featured: "Featured",
  price: "Price, low to high",
  "price-desc": "Price, high to low",
  rating: "Best rated",
  newest: "Newest",
};

type Props = {
  brands: CategoryListing["facets"]["brands"];
  colors: CategoryListing["facets"]["colors"];
};

/** The filters live in the URL, so that a filtered page can be shared and reloaded. */
export function Filters({ brands, colors }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();
  // The controls show the new choice at once, and the URL changes when the new page is there.
  // `useSearchParams` can be null in the types because the app has a pages directory too.
  const [query, setQuery] = useOptimistic(useSearchParams()?.toString() ?? "");
  const search = new URLSearchParams(query);

  function navigate() {
    startTransition(() => {
      setQuery(search.toString());
      router.push(`${pathname}?${search}`, { scroll: false });
    });
  }

  function changeSort(value: string) {
    search.set("sort", value);
    search.delete("page");
    navigate();
  }

  function toggle(facet: string, name: string, isChecked: boolean) {
    if (isChecked) search.append(facet, name);
    else search.delete(facet, name);
    navigate();
  }

  return (
    <form className="filters" aria-label="Filters" aria-busy={isPending} data-testid="filters">
      <label className="field">
        <span>Sort by</span>
        <select
          className="select"
          name="sort"
          value={search.get("sort") ?? "featured"}
          onChange={(event) => changeSort(event.target.value)}
        >
          {Object.entries(SORT_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <Facet
        title="Brand"
        name="brand"
        options={brands}
        selected={search.getAll("brand")}
        onToggle={toggle}
      />
      <Facet
        title="Color"
        name="color"
        options={colors}
        selected={search.getAll("color")}
        onToggle={toggle}
      />
    </form>
  );
}

function Facet({
  title,
  name,
  options,
  selected,
  onToggle,
}: {
  title: string;
  name: string;
  options: { name: string; count: number }[];
  selected: string[];
  onToggle: (facet: string, name: string, isChecked: boolean) => void;
}) {
  return (
    <fieldset>
      <legend>{title}</legend>
      {options.map((option) => (
        <label key={option.name}>
          <input
            type="checkbox"
            name={name}
            value={option.name}
            checked={selected.includes(option.name)}
            onChange={(event) => onToggle(name, option.name, event.target.checked)}
          />
          <span>{option.name}</span>
          <span>{option.count}</span>
        </label>
      ))}
    </fieldset>
  );
}

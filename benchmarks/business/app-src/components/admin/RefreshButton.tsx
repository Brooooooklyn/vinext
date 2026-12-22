"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

/** Asks the server for the page again, without losing the state of the client components. */
export function RefreshButton() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  return (
    <button
      type="button"
      className="button button-quiet"
      disabled={isPending}
      onClick={() => startTransition(() => router.refresh())}
      data-testid="refresh-dashboard"
    >
      {isPending ? "Refreshing…" : "Refresh"}
    </button>
  );
}

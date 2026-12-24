import Link from "next/link";

// No forbidden.tsx, unauthorized.tsx or not-found.tsx exists in this app, so
// these routes render Next.js's built-in pages.
export default function BuiltinAccessPage() {
  return (
    <>
      <h1 id="builtin-access-home">Built-in access pages</h1>
      <Link id="navigate-forbidden" href="/builtin-access/forbidden">
        forbidden page
      </Link>
      <Link id="navigate-unauthorized" href="/builtin-access/unauthorized">
        unauthorized page
      </Link>
      <Link id="navigate-client-forbidden" href="/builtin-access/client-forbidden">
        forbidden client page
      </Link>
      <Link id="navigate-layout-forbidden" href="/builtin-access/layout-forbidden">
        forbidden layout
      </Link>
      <Link id="navigate-group-forbidden" href="/group-dynamic/403">
        forbidden group page
      </Link>
      <Link id="navigate-group-unauthorized" href="/group-dynamic/401">
        unauthorized group page
      </Link>
      <Link id="navigate-slots-403" href="/builtin-access/slots/ready/403">
        forbidden page beside a slot
      </Link>
      <Link id="navigate-slots-404" href="/builtin-access/slots/ready/404">
        missing page beside a slot
      </Link>
      <Link id="navigate-slots-401" href="/builtin-access/slots/ready/401">
        unauthorized page beside a slot
      </Link>
      <Link id="navigate-slots-held" href="/builtin-access/slots/held/403" prefetch={false}>
        forbidden page with late metadata
      </Link>
      <Link id="navigate-slots-metadata" href="/builtin-access/slots/signals/404" prefetch={false}>
        page whose metadata is missing
      </Link>
    </>
  );
}

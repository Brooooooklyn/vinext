/**
 * Test fixture: a layout with a parallel slot, whose forbidden.tsx renders its
 * own <title>. The document renders the slot beside the boundary that catches
 * the page's forbidden(), with the page's generateMetadata() title too.
 */
export default function Layout({
  children,
  sidebar,
}: {
  children: React.ReactNode;
  sidebar: React.ReactNode;
}) {
  return (
    <div id="caught-boundary-title-layout">
      {children}
      {sidebar}
    </div>
  );
}

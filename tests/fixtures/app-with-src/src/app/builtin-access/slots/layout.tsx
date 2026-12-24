// Named by this when a page's generateMetadata() returns no title.
export const metadata = { title: "Slots layout title" };

export default function SlotsLayout({
  children,
  sidebar,
}: {
  children: React.ReactNode;
  sidebar: React.ReactNode;
}) {
  return (
    <>
      {children}
      {sidebar}
    </>
  );
}

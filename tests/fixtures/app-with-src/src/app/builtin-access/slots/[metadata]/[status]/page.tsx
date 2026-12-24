import { forbidden, notFound, unauthorized } from "next/navigation";
import { holdMetadata } from "../../held-metadata";

type Props = { params: Promise<{ metadata: string; status: string }> };

// No not-found.tsx exists in this app either, so each signal renders Next.js's
// built-in page, whose title competes with this one.
export async function generateMetadata({ params }: Props) {
  const { metadata, status } = await params;
  // Misses the document's head, but not the browser's first render.
  if (metadata === "delayed") await new Promise((resolve) => setTimeout(resolve, 5));
  if (metadata === "held") await holdMetadata();
  if (metadata === "signals") {
    await new Promise((resolve) => setTimeout(resolve, 100));
    signal(status);
  }
  return { title: "Page metadata title", description: "Page metadata description" };
}

export default async function SlotsPage({ params }: Props) {
  const { metadata, status } = await params;
  if (metadata !== "signals") signal(status);
  return <h1>Page of missing metadata</h1>;
}

function signal(status: string): never {
  if (status === "403") forbidden();
  if (status === "401") unauthorized();
  notFound();
}

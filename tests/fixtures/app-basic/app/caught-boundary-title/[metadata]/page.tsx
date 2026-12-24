import { forbidden } from "next/navigation";

type Props = { params: Promise<{ metadata: string }> };

export async function generateMetadata({ params }: Props) {
  if ((await params).metadata === "slow") {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return { title: "Page title", description: "Page description" };
}

export default async function Page() {
  // Slower than the "ready" metadata, which the document renders with its shell.
  await new Promise((resolve) => setTimeout(resolve, 100));
  forbidden();
}

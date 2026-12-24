import { Suspense } from "react";

type FlightFramingState = typeof globalThis & {
  __finishStreamingPage?: () => void;
};

export const dynamic = "force-dynamic";

async function Late() {
  await new Promise<void>((resolve) => {
    (globalThis as FlightFramingState).__finishStreamingPage = resolve;
  });
  return <p>late</p>;
}

export default function StreamingPage() {
  return (
    <main>
      <Suspense fallback={<p>waiting</p>}>
        <Late />
      </Suspense>
    </main>
  );
}

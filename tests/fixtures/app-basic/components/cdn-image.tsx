"use client";

import { Suspense, useEffect, useState } from "react";
import Image from "next/image";

type RemoteImage = { src: string; width: number; height: number };

/** Images on an image CDN, one unpic has a URL format for. */
export const CDN_IMAGE = { src: "https://images.unsplash.com/photo-1", width: 300, height: 200 };
export const LARGE_CDN_IMAGE = {
  src: "https://images.unsplash.com/photo-2",
  width: 600,
  height: 400,
};
export const OTHER_IMAGE = { src: "https://example.com/a.png", width: 300, height: 200 };

/** Shows one remote image after the other, and the image of every event. */
export function RemoteImages({
  images,
  remount = false,
}: {
  images: (RemoteImage | null)[];
  /** Gives every image an <img> of its own. */
  remount?: boolean;
}) {
  const [index, setIndex] = useState(0);
  const [events, setEvents] = useState<string[]>([]);
  // As a theme provider does: an update above the boundary as it hydrates.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const image = images[index];
  const log = (event: React.SyntheticEvent<HTMLImageElement>) => {
    const { pathname } = new URL(event.currentTarget.currentSrc);
    setEvents((current) => [...current, event.type + pathname]);
  };

  return (
    <div style={{ width: 200 }}>
      <button id="next" onClick={() => setIndex(index + 1)}>
        {mounted ? "Next" : "Loading"}
      </button>
      <Suspense fallback={<p>Loading</p>}>
        {image ? (
          <Image
            key={remount ? index : 0}
            id="client"
            {...image}
            alt="Remote"
            priority
            onLoad={log}
            onError={log}
          />
        ) : null}
      </Suspense>
      <p id="events">{events.join(" ")}</p>
    </div>
  );
}

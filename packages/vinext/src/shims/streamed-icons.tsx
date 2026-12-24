"use client";

import { useLayoutEffect, type ReactElement } from "react";
import { createInlineScriptTag } from "../server/html.js";
import { useMetadataPlacement } from "./caught-not-found-boundaries.js";
import { renderMetadataElementsToHtml } from "./metadata-html.js";

const STREAMED_ICON_ATTRIBUTE = "data-vinext-streamed-icon";

function getStreamedIconOrder(icon: HTMLLinkElement, metadataKey: string): number | null {
  const marker = icon.getAttribute(STREAMED_ICON_ATTRIBUTE);
  const prefix = `${metadataKey}:`;
  if (!marker?.startsWith(prefix)) {
    return null;
  }

  const order = Number(marker.slice(prefix.length));
  return Number.isInteger(order) && order >= 0 ? order : null;
}

export function reconcileStreamedIcons(metadataKey: string): void {
  document
    .querySelectorAll<HTMLLinkElement>(`body link[${STREAMED_ICON_ATTRIBUTE}]`)
    .forEach((icon) => document.head.appendChild(icon));

  const ownedIcons = [
    ...document.querySelectorAll<HTMLLinkElement>(`head link[${STREAMED_ICON_ATTRIBUTE}]`),
  ];
  const retainedIcons = new Map<number, HTMLLinkElement>();

  for (const icon of ownedIcons) {
    const order = getStreamedIconOrder(icon, metadataKey);
    if (order === null) {
      icon.remove();
      continue;
    }

    const previousIcon = retainedIcons.get(order);
    if (previousIcon) {
      previousIcon.remove();
    }
    retainedIcons.set(order, icon);
  }

  for (const [, icon] of [...retainedIcons].sort(
    ([leftOrder], [rightOrder]) => leftOrder - rightOrder,
  )) {
    document.head.appendChild(icon);
  }
}

export function StreamedIconsInsertion({ metadataKey }: { metadataKey: string }) {
  useLayoutEffect(() => reconcileStreamedIcons(metadataKey), [metadataKey]);
  return null;
}

const REINSERT_STREAMED_ICONS_SCRIPT = `document.querySelectorAll('body link[rel="icon"], body link[rel="apple-touch-icon"]').forEach(el => document.head.appendChild(el));const a='data-vinext-streamed-icon',o=el=>{const m=el.getAttribute(a),i=m.lastIndexOf(':');return Number(m.slice(i+1))};[...document.querySelectorAll('link['+a+']')].sort((l,r)=>o(l)-o(r)).forEach(el=>document.head.appendChild(el))`;

/**
 * Metadata streamed into the body, as parser-inserted markup in a hidden host.
 * Metadata with icons, which has a key, is followed by the script that moves
 * them into the head before hydration.
 *
 * With `hoistsTags`, React renders a document's tags instead, so it puts those
 * ready with the shell in the head, as in Next.js, and only later ones stay in
 * the body. The host keeps the icons, which the script orders in the head, and
 * the tags that `useMetadataPlacement` leaves in the body.
 *
 * The tags arrive as React elements and are serialized here, where they
 * render. Serialized on the server, their markup would also reach the inline
 * Flight payload, so the document would carry every tag, such as <title>,
 * twice.
 */
export function StreamedMetadata({
  tags,
  metadataKey,
  scriptNonce,
  hoistsTags = false,
}: {
  tags: readonly ReactElement[];
  metadataKey: string;
  scriptNonce?: string;
  hoistsTags?: boolean;
}) {
  const { titleInBody, titleInHead, othersInHead } = useMetadataPlacement(hoistsTags);
  const isIcon = (tag: ReactElement): boolean =>
    typeof Reflect.get(tag.props as object, STREAMED_ICON_ATTRIBUTE) === "string";
  const hostTags = tags.filter((tag) =>
    tag.type === "title" ? titleInBody : !othersInHead || isIcon(tag),
  );
  return (
    <>
      {!hoistsTags || hostTags.length > 0 ? (
        <div
          hidden
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html:
              renderMetadataElementsToHtml(hostTags) +
              (metadataKey
                ? createInlineScriptTag(REINSERT_STREAMED_ICONS_SCRIPT, scriptNonce)
                : ""),
          }}
        />
      ) : null}
      {/* Also removes the icons the previous page left in the head. */}
      <StreamedIconsInsertion metadataKey={metadataKey} />
      {tags.filter((tag) => (tag.type === "title" ? titleInHead : othersInHead && !isIcon(tag)))}
    </>
  );
}

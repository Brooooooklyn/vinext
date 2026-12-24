import type React from "react";
import { Image as UnpicImage } from "@unpic/react";

type ImgProps = React.ComponentProps<"img">;

// unpic's component has no hooks: it only turns its props into an <img>.
const { render: renderUnpicImage } = UnpicImage as unknown as {
  render: (props: object, ref: null) => React.ReactElement<ImgProps>;
};

/** The URLs of the resized images, in the format of the image CDN. */
export function getCdnImageUrls(
  src: string,
  width: number,
  height: number,
): Pick<ImgProps, "src" | "srcSet"> {
  const { props } = renderUnpicImage({ src, width, height, layout: "constrained" }, null);
  return { srcSet: props.srcSet, src: props.src };
}

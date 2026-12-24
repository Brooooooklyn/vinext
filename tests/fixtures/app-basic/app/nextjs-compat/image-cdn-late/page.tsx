import Image from "next/image";
import Link from "next/link";
import { CDN_IMAGE, RemoteImages } from "../../../components/cdn-image";

export default function LateImageCdnPage() {
  return (
    <main>
      <Image src="https://example.com/a.png" alt="Not on an image CDN" width={30} height={20} />
      <RemoteImages images={[null, CDN_IMAGE, CDN_IMAGE]} remount />
      <Link id="lazy-images" href="/nextjs-compat/image-cdn-lazy">
        Lazy images
      </Link>
    </main>
  );
}

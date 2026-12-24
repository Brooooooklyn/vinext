import { CDN_IMAGE, RemoteImages } from "../components/cdn-image";

export default function ImageCdnPagesPage() {
  return <RemoteImages images={[CDN_IMAGE]} />;
}

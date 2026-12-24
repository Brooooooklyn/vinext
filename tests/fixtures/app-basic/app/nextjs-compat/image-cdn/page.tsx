import {
  CDN_IMAGE,
  LARGE_CDN_IMAGE,
  OTHER_IMAGE,
  RemoteImages,
} from "../../../components/cdn-image";

export default function ImageCdnPage() {
  return <RemoteImages images={[CDN_IMAGE, LARGE_CDN_IMAGE, OTHER_IMAGE, CDN_IMAGE]} />;
}

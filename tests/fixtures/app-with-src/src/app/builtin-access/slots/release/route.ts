import { releaseMetadata } from "../held-metadata";

export const dynamic = "force-dynamic";

export function GET() {
  releaseMetadata();
  return new Response("released");
}

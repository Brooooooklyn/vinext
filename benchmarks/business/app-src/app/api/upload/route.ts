import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

const MAX_BYTES = 10 * 1024 * 1024;

/** Takes one file in the multipart field `file`, and returns its size and SHA-256. */
export async function POST(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "invalid_form" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "missing_file" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "file_too_large", maxBytes: MAX_BYTES }, { status: 413 });
  }

  const content = Buffer.from(await file.arrayBuffer());
  return NextResponse.json(
    {
      name: file.name,
      type: file.type,
      size: content.byteLength,
      sha256: createHash("sha256").update(content).digest("hex"),
    },
    { status: 201 },
  );
}

import { compare } from "bcryptjs";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { DEMO_USER, SESSION_COOKIE, SESSION_SECONDS, signSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

const credentialsSchema = z.object({
  email: z
    .string()
    .email()
    .transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(72),
});

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => undefined);
  const parsed = credentialsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const { email, password } = parsed.data;
  // Compare for unknown addresses too, so that the time does not tell which accounts exist.
  const matches = await compare(password, DEMO_USER.passwordHash);
  if (!matches || email !== DEMO_USER.email) {
    return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });
  }

  const user = { id: DEMO_USER.id, email: DEMO_USER.email, name: DEMO_USER.name };
  const response = NextResponse.json({ user });
  response.cookies.set(SESSION_COOKIE, await signSession(user), {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: SESSION_SECONDS,
  });
  return response;
}

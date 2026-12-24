import { jwtVerify, SignJWT } from "jose";
import { jwtSecret } from "./env";
import type { SessionUser } from "./types";

/** The cookie that holds the session token. */
export const SESSION_COOKIE = "session";

/** The request header in which proxy.ts passes the verified user's id to the page. */
export const USER_ID_HEADER = "x-user-id";

/** The one account that can log in. Its password is DEMO_PASSWORD. */
export const DEMO_USER: SessionUser & { passwordHash: string } = {
  id: 42,
  email: "demo@example.com",
  name: "Dana Demo",
  // bcrypt, cost 10
  passwordHash: "$2b$10$uEoAQUNoXIE8BIKVUbPIeO8NRU0VMpt7UYb/RqVupv5NRHUNAFdiu",
};

export const DEMO_PASSWORD = "correct-horse-battery-staple";

const ALGORITHM = "HS256";
const ISSUER = "business-bench";
export const SESSION_SECONDS = 60 * 60 * 24 * 7;

function secretKey(): Uint8Array {
  return new TextEncoder().encode(jwtSecret());
}

/** A signed session token for `user`, valid for a week. */
export function signSession(user: SessionUser): Promise<string> {
  return new SignJWT({ email: user.email, name: user.name })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(String(user.id))
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_SECONDS}s`)
    .sign(secretKey());
}

/** The user of a session token, or null if the token is missing, invalid or expired. */
export async function verifySession(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify<Omit<SessionUser, "id">>(token, secretKey(), {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
    });
    const id = Number(payload.sub);
    if (!Number.isSafeInteger(id)) return null;
    return { id, email: payload.email, name: payload.name };
  } catch {
    return null;
  }
}

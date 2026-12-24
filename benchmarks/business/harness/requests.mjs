// Request parts that are the same for every target. The bodies are in payloads/.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { jwtSecret } from "../app-src/lib/env.ts";

// As in app-src/lib/auth.ts, which only a project with its dependencies can import.
const DEMO_USER = { id: 42, email: "demo@example.com", name: "Dana Demo" };

const headersOf = (name) =>
  JSON.parse(
    readFileSync(path.join(import.meta.dirname, "payloads", `${name}.headers.json`), "utf8"),
  );
const base64url = (value) => Buffer.from(value).toString("base64url");

/** `session=<token>`: what signSession in app-src/lib/auth.ts makes at a login, valid for a week. */
export async function sessionCookie() {
  const iat = Math.floor(Date.now() / 1000);
  const { id, email, name } = DEMO_USER;
  const claims = {
    email,
    name,
    sub: String(id),
    iss: "business-bench",
    iat,
    exp: iat + 7 * 86_400,
  };
  const signed = [{ alg: "HS256" }, claims]
    .map((part) => base64url(JSON.stringify(part)))
    .join(".");
  const signature = createHmac("sha256", jwtSecret()).update(signed).digest("base64url");
  return `session=${signed}.${signature}`;
}

/** The content type and the signature of payloads/webhook.json. */
export const webhookHeaders = () => headersOf("webhook");

/** With the boundary of payloads/upload.bin. */
export const uploadContentType = () => headersOf("upload")["content-type"];

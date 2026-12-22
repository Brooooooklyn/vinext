/**
 * The app's environment variables, with the defaults of a local run. Call these at request time:
 * on Workers the values are bindings, which `process.env` exposes with Node.js compatibility.
 */

/** The mock upstream, backend/server.mjs. */
export function backendUrl(): string {
  return process.env.BACKEND_URL ?? "http://127.0.0.1:9100";
}

/** pgbouncer in front of Postgres, see backend/pg.sh. */
export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? "postgres://bench:bench@127.0.0.1:6432/bench";
}

/** Signs and verifies session tokens (HS256). */
export function jwtSecret(): string {
  return process.env.JWT_SECRET ?? "local-jwt-secret-0123456789abcdef0123456789abcdef";
}

/** Signs payment webhooks (HMAC-SHA256). */
export function webhookSecret(): string {
  return process.env.WEBHOOK_SECRET ?? "whsec_local_0123456789abcdef0123456789abcdef";
}

import { Client, Pool, type QueryResultRow } from "pg";
import { databaseUrl } from "./env";

/** Runs one parameterised statement and returns its rows. */
export type Query = <Row extends QueryResultRow>(
  sql: string,
  params?: readonly unknown[],
) => Promise<Row[]>;

/** On Workers, a socket belongs to the request that opened it and no other request can use it. */
const isWorkerd = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

let pool: Pool | undefined;

/**
 * Calls `fn` with a function that queries the database. Use one `withDb` per request, and start
 * independent queries together:
 *
 *   const [user, orders] = await withDb((query) => Promise.all([query(...), query(...)]));
 *
 * This is the app's only runtime-specific code. Both runtimes connect to pgbouncer.
 *
 * - Node.js: one pool for the process, so parallel queries use one connection each.
 * - Workers: one client for this call, closed when `fn` is done. Parallel queries share its
 *   connection: pg's pipeline mode sends them without waiting for each other's results.
 */
export async function withDb<T>(fn: (query: Query) => Promise<T>): Promise<T> {
  if (!isWorkerd) {
    return fn(queryOn((pool ??= createPool())));
  }
  const client = new Client({ connectionString: databaseUrl(), pipeline: true });
  await client.connect();
  try {
    return await fn(queryOn(client));
  } finally {
    await client.end();
  }
}

/** One statement on its own. For several statements, `withDb` saves connections on Workers. */
export const query: Query = (sql, params) => withDb((run) => run(sql, params));

function createPool(): Pool {
  const created = new Pool({ connectionString: databaseUrl(), max: 10 });
  // Without a listener, losing an idle connection would end the process.
  created.on("error", (error) => console.error("Lost an idle database connection:", error));
  return created;
}

function queryOn(connection: Pool | Client): Query {
  return async <Row extends QueryResultRow>(sql: string, params: readonly unknown[] = []) => {
    const result = await connection.query<Row>(sql, [...params]);
    return result.rows;
  };
}

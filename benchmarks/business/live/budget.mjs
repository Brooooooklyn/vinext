// The limit on hosted requests: live/budget.json holds the limits, live/spent.json what was sent so far.
//
//   const purse = reserve({ cloudflare: 300, vercel: 40 });   // throws when the limits don't allow it
//   purse.spend("cloudflare");                                // before each request; throws when the reserve is used up
//   purse.close();                                            // gives back what was not spent
//
// The whole reserve counts as spent until close(). A script that dies has therefore spent it, and two
// scripts that run at the same time can't exceed the limits together.
//
// With BENCH_LOCAL=<port> (see live/hosts.mjs) nothing leaves this machine, and the count is kept in a file of its own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LIVE = import.meta.dirname;
const local = process.env.BENCH_LOCAL;
// Anything else would send to the hosts and count here only. live/hosts.mjs reads the same variable.
if (local !== undefined && !(Number.isInteger(+local) && +local >= 1024 && +local <= 65532))
  throw new Error("BENCH_LOCAL must be a port from 1024 to 65532, or not set at all");
const spentFile = local
  ? path.join(os.tmpdir(), `bizbench-spent-${local}.json`)
  : path.join(LIVE, "spent.json");
const lock = `${spentFile}.lock`;
if (local && !fs.existsSync(spentFile)) fs.writeFileSync(spentFile, '{"vercel":0,"cloudflare":0}');
export const HOSTS = ["cloudflare", "vercel"];
export const LIMITS = JSON.parse(fs.readFileSync(path.join(LIVE, "budget.json"), "utf8")).limits;

const whole = (n) => Number.isInteger(n) && n >= 0;
/** A count that is not a number would pass every comparison with a limit. */
function checked(counts, file) {
  for (const host of HOSTS)
    if (!whole(counts[host])) throw new Error(`${file} has no whole number for ${host}`);
  return counts;
}
checked(LIMITS, "budget.json");
const read = () => checked(JSON.parse(fs.readFileSync(spentFile, "utf8")), spentFile);
/** Changes spent.json while no other script does. */
function change(update) {
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || i > 200) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    const spent = read();
    update(spent);
    checked(spent, "The new count");
    fs.writeFileSync(`${spentFile}.new`, JSON.stringify(spent));
    fs.renameSync(`${spentFile}.new`, spentFile);
    return spent;
  } finally {
    fs.rmdirSync(lock);
  }
}
export function left() {
  const spent = read();
  return Object.fromEntries(HOSTS.map((host) => [host, LIMITS[host] - spent[host]]));
}
/**
 * List price in dollars, on the high side: what a million requests cost beyond the included amounts.
 * Workers: request 0.30, 60 ms CPU 1.20, three log events 1.80, storage 0.70. Vercel: the dearest page of live/cost.mjs, doubled.
 */
const PER_MILLION = { cloudflare: 4, vercel: 25 };
export const price = (plan) =>
  HOSTS.reduce((sum, host) => sum + ((plan[host] ?? 0) * PER_MILLION[host]) / 1e6, 0);

export function reserve(plan) {
  const amounts = Object.fromEntries(HOSTS.map((host) => [host, Math.ceil(plan[host] ?? 0)]));
  if (!HOSTS.every((host) => whole(amounts[host]))) throw new Error("A plan needs whole numbers");
  change((spent) => {
    for (const host of HOSTS)
      if (spent[host] + amounts[host] > LIMITS[host])
        throw new Error(
          `${amounts[host]} requests to ${host} are over the limit: ${LIMITS[host] - spent[host]} left`,
        );
    for (const host of HOSTS) spent[host] += amounts[host];
  });
  const used = { cloudflare: 0, vercel: 0 };
  let open = true;
  function close() {
    if (!open) return;
    open = false;
    process.off("exit", close);
    const spent = change((s) => {
      for (const host of HOSTS) s[host] -= amounts[host] - used[host];
    });
    console.log(
      `sent ${used.cloudflare} to Cloudflare and ${used.vercel} to Vercel; in total ${spent.cloudflare} of ${LIMITS.cloudflare} and ${spent.vercel} of ${LIMITS.vercel}`,
    );
  }
  const purse = {
    used,
    /** Call it before the request, with all the requests that this one causes on that host. */
    spend(host, n = 1) {
      if (!open) throw new Error("This reserve is closed");
      if (!HOSTS.includes(host) || !whole(n)) throw new Error(`Can't count ${n} to ${host}`);
      if (used[host] + n > amounts[host])
        throw new Error(`The reserve of ${amounts[host]} requests to ${host} is used up`);
      used[host] += n;
    },
    close,
  };
  process.on("exit", close);
  console.log(
    `may send ${amounts.cloudflare} requests to Cloudflare and ${amounts.vercel} to Vercel, at most $${price(amounts).toFixed(2)}`,
  );
  return purse;
}

# Business scenarios: vinext on workerd against Next.js on Node.js and Vercel

One Next.js app with 26 common requests (storefront, back office, accounts, content, APIs), built unchanged with vinext and with
Next.js, and measured on one machine: CPU time per request, throughput, time in the server, cold start, page weight and
memory. Each server is one process on one CPU core.

## Local

Needs Linux with 4 CPUs, Postgres and pgbouncer, `wrk`, `oha`, and Node.js 26.15.1 in
`/opt/nodes/node-v26.15.1-linux-x64` (`NODE_BIN` in `harness/targets.mjs`). First run `pnpm install` and
`pnpm exec playwright install chromium` in the root of the repository.

```sh
node harness/setup.mjs           # packs vinext from this repository, installs the projects in targets/
node harness/build.mjs           # builds the four targets
node harness/capture.mjs         # records the client navigation and the Server Action in a browser
node harness/browsercheck.mjs    # every page works in a browser
node harness/parity.mjs          # the targets do the same work
node harness/bench.mjs --round=1 --out=results/local.jsonl  # repeat for rounds 2, 3, ...
node harness/summarise.mjs       # medians over the rounds
```

Also: `warmcurve.mjs` (CPU of the 1st, 2nd, ... request of a fresh server), `coldstart.mjs`, `pageweight.mjs` (what a first visit
downloads) and `variant.mjs` (the same app with another checkout of vinext).

To compare a change, build it with `variant.mjs`, record its requests with `BIZBENCH_TARGETS_DIR=<variant> node
harness/capture.mjs --targets=vinext-workerd`, and list the variants in a file for `ab.mjs`, which takes turns between them.

To see where CPU time goes: `profile.mjs` (JavaScript CPU profile of one scenario, for Node.js and workerd alike), `nativeprofile.mjs`
(the same with Linux `perf`: C++, V8 and the kernel too; needs root and `linux-tools-generic`) and `v8-flags.mjs` (workerd with other V8
flags).

| Target           | What runs                                                                              |
| ---------------- | -------------------------------------------------------------------------------------- |
| `vinext-workerd` | `workerd serve`, one isolate with the 128 MB limit of Workers, never `--multithreaded` |
| `vinext-node`    | vinext's standalone Node.js server                                                     |
| `next-node`      | Next.js standalone server                                                              |
| `next-vercel-fn` | the functions of `vercel build` behind a small local launcher; not in the main table   |

The server runs on CPU 1, the load generator on CPU 2, the mock API and the database on CPU 3. Nothing else may use the machine.

# Business scenarios: vinext on workerd against Next.js on Node.js and Vercel

One Next.js app with 26 common requests (storefront, back office, accounts, content, APIs), built unchanged with vinext and with
Next.js, and measured in two ways:

- **Local** (`harness/`): each server is one process on one CPU core. Measures CPU time per request, throughput, time in the server,
  cold start, page weight and memory.
- **Hosted** (`live/`): the same app on Vercel and on Cloudflare Workers, a few thousand requests in total, one at a time. Measures
  CPU time and waiting _inside_ the servers. It is not a load test: Vercel allows those only on Enterprise plans.

## Local

Needs Linux with 4 CPUs, Postgres and pgbouncer, `wrk`, `oha`, and Node.js 24 and 26 in `/opt/nodes`. First run `pnpm install` and
`pnpm exec playwright install chromium` in the root of the repository.

```sh
node harness/setup.mjs           # packs vinext from this repository, installs the projects in targets/
node harness/build.mjs           # builds the four targets
node harness/capture.mjs         # records the client navigation and the Server Action in a browser
node harness/browsercheck.mjs    # every page works in a browser
node harness/parity.mjs          # the targets do the same work
node harness/bench.mjs --round=1 --out=results/local.jsonl     # repeat for rounds 2, 3, ...
node harness/summarise.mjs       # medians over the rounds
```

Also: `warmcurve.mjs` (CPU of the 1st, 2nd, ... request of a fresh server), `coldstart.mjs`, `pageweight.mjs`, `profile.mjs`
(JavaScript CPU profile of one scenario, for Node.js and workerd alike), `nativeprofile.mjs` (the same with Linux `perf`: C++,
V8 and the kernel too; needs root and `linux-tools-generic`), `variant.mjs` (the same app with another checkout of vinext) and
`v8-flags.mjs` (workerd with other V8 flags).

To compare a change, build it with `variant.mjs`, record its requests with `BIZBENCH_TARGETS_DIR=<variant> node
harness/capture.mjs --targets=vinext-workerd`, and list the variants in a file for `ab.mjs`, which takes turns between them.

| Target           | What runs                                                                              |
| ---------------- | -------------------------------------------------------------------------------------- |
| `vinext-workerd` | `workerd serve`, one isolate with the 128 MB limit of Workers, never `--multithreaded` |
| `vinext-node`    | vinext's standalone Node.js server                                                     |
| `next-node`      | Next.js standalone server                                                              |
| `next-vercel-fn` | the functions of `vercel build` behind a small local launcher; not in the main table   |

The server runs on CPU 1, the load generator on CPU 2, the mock API and the database on CPU 3. Nothing else may use the machine.

## Hosted

`live/prepare.mjs` makes the two projects and `live/state.json` (names and a key, not committed). Add `workersSubdomain` and
`cloudflareAccount` to that file by hand. `live/collect.mjs` sends no API token, because a proxy added it here: elsewhere, add an
`Authorization` header to its request. Deploy the projects, then:

```sh
node live/next-requests.mjs                   # the client navigation and the Server Action of the Next.js app
node live/capture.mjs vinextEast              # the same for vinext, recorded in a browser
node live/measure.mjs --target=next           # stops at 10,000 requests per host over all runs
node live/measure.mjs --target=vinextEast
node live/collect.mjs <run>                   # downloads the Workers logs and traces of that run
node live/analyse.mjs --next=<run>,<run> --cpu=<run> --waits=<run with traces> --json=live/results/live.json
node live/ab.mjs                              # two builds of vinext take turns; then collect.mjs for both files
node live/ab-report.mjs <run of vinextEast> <run of vinext> --json=live/results/ab-summary.json
node live/cost.mjs live/results/live.json <Worker run with traces> <Next.js run> --json=live/results/cost.json
node live/cold.mjs                            # the first requests after a quiet period
node live/ab.mjs --scenarios=relay-50,relay-10   # another server's stream, passed on
node live/static.mjs                          # a page from the Worker against the same page as a static file
```

`<run>` is a file such as `live/results/next-<time>.json`. `report/data.mjs` reads the two runs on Vercel by their names: change them there
for new runs. `live/capture.mjs` needs Playwright in `NODE_PATH` and a proxy in `HTTPS_PROXY`.

CPU time on Vercel is the process's own counter, read before and after each scenario. On Workers it is `cpuTimeMs` of the Worker and
its cache Workers. Tracing is off when CPU is measured, and a second run with tracing on shows what a request waits for.

## Report

`node report/data.mjs` turns `results/` and `live/results/` into the tables in `report/data/`, and `report/index.html` with `report/report.js`
shows them. The numbers marked `data-draw="num"` in the text come from those tables. The others, such as ranges and percentages, were typed by hand:
check them after new measurements. The tables about the patches are written by hand in `report/words.mjs`.
The raw files of the hosted runs are not committed.
`experiments/` has the changes to vinext and workerd that the measurements suggested.

## What to know before quoting a number

- The lowest and the highest of three to five rounds of the same request differ by 22% in the median, and by more than 30% in a third of
  the cases. Differences under about 20% for a single request mean nothing.
- The hosted runs are small: 34 to 40 requests for each page, so the hosted CPU times of two builds of vinext cannot be told apart.

- `app-src/` has no code for one framework only, except `lib/db.ts`: a pool on Node.js, one connection per request on workerd.
- Locally, workerd is the npm release named in `harness/package.json`, and pgbouncer stands in for Hyperdrive.
- vinext renders 57 pages fewer at build time than Next.js, so build times are not comparable.
- Compression is off, except in `results/ab-compression.jsonl` and `results/ab-zstd.jsonl`.
- Next.js also computes ETags, vinext does not. On the landing page that is about a quarter of Next.js's CPU time.
- workerd runs with the 128 MB limit of Workers, Node.js without a limit.
- `og-image` on `vinext-node` uses native `sharp`, the others a WebAssembly renderer: not comparable.
- `isr-churn` depends on time as well as on requests: compare the calls to the mock API too.
- Local cached pages come from memory. On Vercel the CDN answers them, and on Workers the Response Store does.
- Over 128 MB, workerd stops the isolate with everything in flight; Cloudflare lets those requests finish. So `admin-table` runs with
  8 connections.
- Not covered: image optimisation, Partial Prerendering and Cache Components.

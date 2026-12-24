# Business scenarios: vinext on workerd against Next.js on Node.js and Vercel

One Next.js app with 26 common requests (storefront, back office, accounts, content, APIs), built unchanged with vinext and with
Next.js.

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
```

| Target           | What runs                                                                              |
| ---------------- | -------------------------------------------------------------------------------------- |
| `vinext-workerd` | `workerd serve`, one isolate with the 128 MB limit of Workers, never `--multithreaded` |
| `vinext-node`    | vinext's standalone Node.js server                                                     |
| `next-node`      | Next.js standalone server                                                              |
| `next-vercel-fn` | the functions of `vercel build` behind a small local launcher                          |

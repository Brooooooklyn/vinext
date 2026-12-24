import { bindings, defineConfig, defineWorker } from "cf/config";
import { createWorkersResponseStoreServiceBindingConfig } from "@vinext/cloudflare/cache/config";

// `vinext init --platform=cloudflare --cdn-cache=response-store --image-optimization=none`: the cache
// that vinext's docs recommend for production. LIVE_* come from live/prepare.mjs.
const name = process.env.LIVE_WORKER!;
const compatibilityDate = "2026-12-17";
// Costs stay bounded whatever happens: a request that uses more CPU time than this is stopped.
const limits = { cpuMs: 3000, subrequests: 60 };

const responseStore = await createWorkersResponseStoreServiceBindingConfig({
  worker: { name: `${name}-response-store`, compatibilityDate },
  bucket: `${name}-response-store-cache-bodies`,
});

export const responseStoreServiceBinding = responseStore.serviceBindingWorker;

export default defineConfig({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  worker: defineWorker({
    name,
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate,
    // The backend is a Worker of the same account: call it through its public address, as Vercel does.
    compatibilityFlags: ["global_fetch_strictly_public"],
    limits,
    observability: { enabled: true, headSamplingRate: 1 },
    ...(process.env.LIVE_REGION ? { placement: { region: process.env.LIVE_REGION } } : {}),
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    ...responseStore.applicationWorker,
    env: {
      ASSETS: bindings.assets(),
      BACKEND_URL: bindings.text(process.env.BACKEND_URL!),
      ...responseStore.applicationWorker.env,
    },
  }),
});

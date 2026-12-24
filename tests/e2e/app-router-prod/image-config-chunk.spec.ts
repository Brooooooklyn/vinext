import { expect, test, type Page, type APIRequestContext } from "@playwright/test";

// The remote image checks of next/image should load only on the routes that
// render it, never with the runtime on every route.
const REMOTE_CHECK_MARKER = "is not configured in images.remotePatterns";
// Those checks use ipaddr.js on the server. The browser has a smaller version.
const IPADDR_MARKER = "neither IPv6 nor IPv4";

async function loadedScripts(page: Page, request: APIRequestContext, path: string) {
  await page.goto(path);
  await page.waitForFunction(() => (window as any).__NEXT_HYDRATED_AT !== undefined);
  const urls = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => new URL(name).pathname.endsWith(".js")),
  );
  const scripts = await Promise.all(urls.map(async (url) => (await request.get(url)).text()));
  return scripts.join("\n");
}

test("only routes that render next/image load its remote image checks", async ({
  page,
  request,
}) => {
  const about = await loadedScripts(page, request, "/about");
  expect(about).not.toContain(REMOTE_CHECK_MARKER);

  const image = await loadedScripts(page, request, "/nextjs-compat/image-blur-placeholder");
  expect(image).toContain(REMOTE_CHECK_MARKER);
  expect(image).not.toContain(IPADDR_MARKER);
  await expect(page.locator("#transparent-image")).toBeVisible();
});

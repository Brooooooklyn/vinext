import type { Page } from "@playwright/test";
import { test, expect } from "../../fixtures";

// An image on an image CDN that unpic knows gets a srcSet in the CDN's own URL
// format. The browser loads unpic, 7 KB compressed, only on a page with such an
// image, and nothing waits for it. Runs on the dev server and on a build.
const UNPIC_MARKER = "ci_url_encoded";
const PHOTO = "https://images.unsplash.com/photo-1?w=300&h=200&fit=min&auto=format";
const LARGE_PHOTO = "https://images.unsplash.com/photo-2?w=600&h=400&fit=min&auto=format";
const OTHER_IMAGE = "https://example.com/a.png";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A promise for something to wait for, and the function that ends the wait. */
function hold() {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  return { release, released };
}

/**
 * Opens a page, and returns the URLs of the remote images it loads and how many
 * scripts had unpic. Those wait for `beforeUnpic`, and fail when it does.
 */
async function open(
  page: Page,
  path: string,
  { beforeUnpic, beforeImage }: Record<string, (() => Promise<void>) | undefined> = {},
) {
  const loaded = { images: [] as string[], unpic: 0 };
  await page.route(/^https:\/\/(?:images\.unsplash|example)\.com\//, async (route) => {
    loaded.images.push(route.request().url());
    await beforeImage?.();
    await route.fulfill({ contentType: "image/png", body: PNG });
  });
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "script") return route.fallback();
    const response = await route.fetch();
    if ((await response.text()).includes(UNPIC_MARKER)) {
      loaded.unpic++;
      try {
        await beforeUnpic?.();
      } catch {
        return route.abort();
      }
    }
    await route.fulfill({ response });
  });
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#next")).toHaveText("Next", { timeout: 20_000 });
  return loaded;
}

for (const { router, path } of [
  { router: "App Router", path: "/nextjs-compat/image-cdn" },
  { router: "Pages Router", path: "/image-cdn-pages" },
]) {
  test(`${router}: an update during hydration leaves the server's <img> as it is`, async ({
    page,
    consoleErrors,
  }) => {
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const image = document.querySelector("#client")!;
        const html = [image.outerHTML];
        new MutationObserver(() => html.push(image.outerHTML)).observe(image, { attributes: true });
        Object.assign(window, { serverImage: { image, html } });
      });
    });
    const unpic = hold();
    const loaded = await open(page, path, { beforeUnpic: () => unpic.released });
    await expect(page.locator("#events")).toHaveText("load/photo-1");
    unpic.release();
    await page.waitForLoadState("networkidle");

    const { isSame, html } = await page.evaluate(() => {
      const { image, html } = (window as any).serverImage;
      return { isSame: image === document.querySelector("#client"), html: html as string[] };
    });
    expect(isSame).toBe(true);
    expect(new Set(html).size).toBe(1);
    expect(html[0]).toContain(` srcset="${PHOTO.replaceAll("&", "&amp;")} 300w,`);
    expect(loaded).toEqual({ images: [PHOTO], unpic: 1 });
    expect(consoleErrors).toEqual([]);
  });
}

test("the <img> of the server's HTML can show other images", async ({ page, consoleErrors }) => {
  const unpic = hold();
  const photo = hold();
  const loaded = await open(page, "/nextjs-compat/image-cdn", {
    beforeUnpic: () => unpic.released,
    beforeImage: () => photo.released,
  });
  const image = page.locator("#client");
  const events = page.locator("#events");
  const element = await image.elementHandle();
  const currentSrc = () => image.evaluate((img: HTMLImageElement) => img.currentSrc);

  // Until unpic has loaded, the image before stays. Its load event is its own,
  // and the browser doesn't load it again for the other dimensions.
  await page.locator("#next").click();
  photo.release();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeTruthy();
  expect(await currentSrc()).toBe(PHOTO);
  await expect(events).toBeEmpty();
  unpic.release();
  await expect(events).toHaveText("load/photo-2");
  expect(await currentSrc()).toBe(LARGE_PHOTO);

  await page.locator("#next").click();
  await expect(events).toHaveText("load/photo-2 load/a.png");
  await expect(image).not.toHaveAttribute("srcset");
  await page.locator("#next").click();
  await expect(events).toHaveText("load/photo-2 load/a.png load/photo-1");

  expect(await image.evaluate((img, first) => img === first, element)).toBe(true);
  expect(new Set(loaded.images)).toEqual(new Set([PHOTO, LARGE_PHOTO, OTHER_IMAGE]));
  expect(loaded.unpic).toBe(1);
  expect(consoleErrors).toEqual([]);
});

/** The size of the box, the image in it, and whether that has loaded. */
const describeImage = (page: Page) =>
  page.locator("#client").evaluate((img: HTMLImageElement) => {
    const { width, height } = img.getBoundingClientRect();
    return [width, height, img.naturalWidth].map(Math.round).join() + (img.complete ? " ok" : "");
  });

test("an image that mounts in the browser keeps its place while unpic loads", async ({
  page,
  consoleErrors,
}) => {
  const unpic = hold();
  const loaded = await open(page, "/nextjs-compat/image-cdn-late", {
    beforeUnpic: () => unpic.released,
  });
  await expect.poll(() => loaded.images).toEqual([OTHER_IMAGE]);
  expect(loaded.unpic).toBe(0);

  // Twice, as the browser has the placeholder in its cache the second time. The
  // box has the container's width, and the image's 3:2 ratio.
  await page.locator("#next").click();
  await expect.poll(() => describeImage(page)).toBe("200,133,300 ok");
  await page.locator("#next").click();
  await expect.poll(() => describeImage(page)).toBe("200,133,300 ok");
  await expect(page.locator("#events")).toBeEmpty();

  const image = page.locator("#client");
  const element = await image.elementHandle();
  unpic.release();
  await expect(page.locator("#events")).toHaveText("load/photo-1");
  expect(await image.getAttribute("srcset")).toContain(`${PHOTO} 300w,`);
  await expect(image).toHaveAttribute("alt", "Remote");
  expect(await image.evaluate((img, first) => img === first, element)).toBe(true);
  expect(loaded).toEqual({ images: [OTHER_IMAGE, PHOTO], unpic: 1 });
  expect(consoleErrors).toEqual([]);
});

test("a lazy image that mounts while unpic loads stays lazy", async ({ page, consoleErrors }) => {
  const unpic = hold();
  const loaded = await open(page, "/nextjs-compat/image-cdn-late", {
    beforeUnpic: () => unpic.released,
  });
  await page.locator("#lazy-images").click();
  // The browser has loaded the placeholder of an image of the same size.
  const eager = page.locator("#eager");
  await expect.poll(() => eager.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(300);
  expect(loaded.images).toEqual([OTHER_IMAGE]);
  unpic.release();

  const last = page.locator("#last");
  await expect(last).toHaveAttribute("srcset", /^https:/);
  await last.scrollIntoViewIfNeeded();
  // Without the one in between, which was never near the viewport.
  await expect
    .poll(() => loaded.images.map((url) => new URL(url).pathname))
    .toEqual(["/a.png", "/eager", "/last"]);
  expect(consoleErrors).toEqual([]);
});

test("an image keeps its place without data: URLs, too", async ({ page }) => {
  await page.route("**/image-cdn-late", async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers(), "content-security-policy": "img-src https:" };
    await route.fulfill({ response, headers });
  });
  await open(page, "/nextjs-compat/image-cdn-late", { beforeUnpic: () => new Promise(() => {}) });
  await page.locator("#next").click();
  await expect.poll(() => describeImage(page)).toBe("200,133,0 ok");
});

test("an image shows as the CDN has it when unpic fails to load", async ({ page }) => {
  let isOffline = true;
  await open(page, "/nextjs-compat/image-cdn-late", {
    beforeUnpic: async () => {
      if (isOffline) throw new Error("offline");
    },
  });
  await page.locator("#next").click();
  const image = page.locator("#client");
  await expect(image).toHaveAttribute("src", "https://images.unsplash.com/photo-1");
  await expect(page.locator("#events")).toHaveText("load/photo-1");

  // The next image tries again.
  isOffline = false;
  await page.locator("#next").click();
  await expect(image).toHaveAttribute("src", PHOTO);
});

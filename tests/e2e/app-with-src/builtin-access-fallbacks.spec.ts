import { test, expect, type Page } from "@playwright/test";
import { waitForAppRouterHydration } from "../helpers";

const BASE = "http://localhost:4181";

// app-with-src has no forbidden.tsx or unauthorized.tsx, so forbidden() and
// unauthorized() render Next.js's built-in 403 and 401 pages at the root
// segment, inside the root layout. A first-layer route group inherits them,
// so they render inside the group's layout too.
// Ported from Next.js: test/e2e/app-dir/forbidden/default/forbidden-default.test.ts
// https://github.com/vercel/next.js/blob/canary/test/e2e/app-dir/forbidden/default/forbidden-default.test.ts
// and test/e2e/app-dir/unauthorized/default/unauthorized-default.test.ts
// https://github.com/vercel/next.js/blob/canary/test/e2e/app-dir/unauthorized/default/unauthorized-default.test.ts

const FORBIDDEN = { status: 403, message: "This page could not be accessed." };
const UNAUTHORIZED = { status: 401, message: "You're not authorized to access this page." };
const NOT_FOUND = { status: 404, message: "This page could not be found." };

const CASES = [
  {
    name: "a page's forbidden()",
    path: "/builtin-access/forbidden",
    linkId: "navigate-forbidden",
    ...FORBIDDEN,
    inGroup: false,
  },
  {
    name: "a page's unauthorized()",
    path: "/builtin-access/unauthorized",
    linkId: "navigate-unauthorized",
    ...UNAUTHORIZED,
    inGroup: false,
  },
  {
    // Thrown while the client renders, so the client tree's root boundary
    // catches it on navigation.
    name: "a client page's forbidden()",
    path: "/builtin-access/client-forbidden",
    linkId: "navigate-client-forbidden",
    ...FORBIDDEN,
    inGroup: false,
  },
  {
    name: "a layout's forbidden()",
    path: "/builtin-access/layout-forbidden",
    linkId: "navigate-layout-forbidden",
    ...FORBIDDEN,
    inGroup: false,
  },
  {
    name: "a first-layer route group page's forbidden()",
    path: "/group-dynamic/403",
    linkId: "navigate-group-forbidden",
    ...FORBIDDEN,
    inGroup: true,
  },
  {
    name: "a first-layer route group page's unauthorized()",
    path: "/group-dynamic/401",
    linkId: "navigate-group-unauthorized",
    ...UNAUTHORIZED,
    inGroup: true,
  },
];

async function expectBuiltInPage(
  page: Page,
  { status, message, inGroup }: { status: number; message: string; inGroup: boolean },
) {
  await expect(page.locator("h1.next-error-h1")).toHaveText(String(status));
  await expect(page.locator("h2")).toHaveText(message);
  await expect(page).toHaveTitle(`${status}: ${message}`);
  await expect(page.locator('html[lang="en"]')).toHaveCount(1);
  await expect(page.locator(".group-root-layout")).toHaveCount(inGroup ? 1 : 0);
  // The built-in page replaces every layout below the root segment.
  await expect(page.locator("#builtin-access-layout")).toHaveCount(0);
}

test.describe("built-in forbidden and unauthorized pages", () => {
  for (const testCase of CASES) {
    test(`renders the built-in ${testCase.status} page for ${testCase.name} on load`, async ({
      page,
    }) => {
      const response = await page.goto(`${BASE}${testCase.path}`);
      expect(response?.status()).toBe(testCase.status);
      await expectBuiltInPage(page, testCase);
    });

    test(`renders the built-in ${testCase.status} page for ${testCase.name} on navigation`, async ({
      page,
    }) => {
      await page.goto(`${BASE}/builtin-access`);
      await expect(page.locator("#builtin-access-home")).toBeVisible();
      await waitForAppRouterHydration(page);

      await page.locator(`#${testCase.linkId}`).click();

      await expect(page).toHaveURL(`${BASE}${testCase.path}`);
      await expectBuiltInPage(page, testCase);
    });
  }

  // The document renders the built-in page beside the layout's slot, along with
  // the title the page's generateMetadata() returned. Next.js mounts both in
  // the browser, where the built-in page's title wins over metadata that has
  // arrived by then, and later metadata's wins over the built-in page's.
  // Observed in Next.js 16.2.7.
  for (const { status, message } of [FORBIDDEN, NOT_FOUND, UNAUTHORIZED]) {
    const title = `${status}: ${message}`;

    for (const metadata of ["ready", "delayed"]) {
      test(`names a page beside a slot by the built-in ${status} page on load with ${metadata} metadata`, async ({
        page,
      }) => {
        await page.addInitScript(() => {
          const titles: string[] = [];
          Object.assign(window, { __titles: titles });
          new MutationObserver(() => {
            if (document.title && titles.at(-1) !== document.title) titles.push(document.title);
          }).observe(document, { childList: true, subtree: true, characterData: true });
        });
        const response = await page.goto(`${BASE}/builtin-access/slots/${metadata}/${status}`);
        expect(response?.status()).toBe(status);
        await waitForAppRouterHydration(page);
        // The metadata's Suspense boundary hydrates after the root.
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => Reflect.get(window, "__titles"))).toEqual([title]);
        await expect(page.locator('meta[name="description"]')).toHaveCount(1);
        await expectBuiltInPage(page, { status, message, inGroup: false });
      });
    }

    test(`names a page beside a slot by the built-in ${status} page on navigation`, async ({
      page,
    }) => {
      await page.goto(`${BASE}/builtin-access`);
      await waitForAppRouterHydration(page);
      await page.locator(`#navigate-slots-${status}`).click();
      await expect(page).toHaveURL(`${BASE}/builtin-access/slots/ready/${status}`);
      await expectBuiltInPage(page, { status, message, inGroup: false });
    });
  }

  test("names a page beside a slot by metadata that arrives after the built-in page mounted", async ({
    page,
    request,
  }) => {
    await request.get(`${BASE}/builtin-access/slots/release`);
    await page.goto(`${BASE}/builtin-access/slots/held/403`, { waitUntil: "commit" });
    await waitForAppRouterHydration(page);
    await expect(page).toHaveTitle(`403: ${FORBIDDEN.message}`);
    await request.get(`${BASE}/builtin-access/slots/release`);
    await expect(page).toHaveTitle("Page metadata title");
    await expect(page.locator("h1")).toHaveText("403");
  });

  // Metadata that a navigation mounts stays out of the head, where the order of
  // the titles would depend on when it arrives. Next.js 16.2.7 differs: there,
  // metadata this late names the document.
  test("names a page beside a slot by the built-in page on navigation when metadata arrives later", async ({
    page,
    request,
  }) => {
    await request.get(`${BASE}/builtin-access/slots/release`);
    await page.goto(`${BASE}/builtin-access`);
    await waitForAppRouterHydration(page);
    await page.locator("#navigate-slots-held").click();
    await expectBuiltInPage(page, { ...FORBIDDEN, inGroup: false });
    await request.get(`${BASE}/builtin-access/slots/release`);
    await expect(page.locator('meta[name="description"]')).toHaveCount(1);
    await expectBuiltInPage(page, { ...FORBIDDEN, inGroup: false });
  });

  // The title the layout gives a page without its own arrives along with the
  // signal, and the built-in page's wins, as in Next.js 16.2.7.
  test("names a page by the built-in 404 page on navigation when its generateMetadata() calls notFound()", async ({
    page,
  }) => {
    await page.goto(`${BASE}/builtin-access`);
    await waitForAppRouterHydration(page);
    await page.locator("#navigate-slots-metadata").click();
    await expect(page.locator("h1.next-error-h1")).toHaveText("404");
    // The metadata's title could still mount after the built-in page's.
    await page.waitForTimeout(500);
    await expectBuiltInPage(page, { ...NOT_FOUND, inGroup: false });
  });

  test("leaves the built-in pages out of a page that renders neither", async ({ request }) => {
    const response = await request.get(`${BASE}/builtin-access`);
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).not.toContain(FORBIDDEN.message);
    expect(html).not.toContain(UNAUTHORIZED.message);
  });

  test("renders the group page for an allowed id", async ({ page }) => {
    const response = await page.goto(`${BASE}/group-dynamic/123`);
    expect(response?.status()).toBe(200);
    await expect(page.locator("#page")).toHaveText("group-dynamic [id]");
    await expect(page.locator(".group-root-layout")).toHaveCount(1);
  });
});

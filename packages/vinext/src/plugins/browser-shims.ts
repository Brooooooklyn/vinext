import type { Plugin } from "vite";
import { toSlash } from "pathslash";

/**
 * Gives the browser its own version of the next/image modules that would load a
 * library there which only the server, or few pages, need: `<module>.browser`
 * in place of `<module>`, for the shims' own relative imports. Every other
 * environment, and anything that doesn't run vinext's plugins, such as a dev
 * dependency optimizer or a unit test, gets the module itself.
 *
 * @param shimsDir vinext's shims directory, with a trailing slash.
 */
export function createBrowserShimsPlugin(shimsDir: string): Plugin {
  return {
    name: "vinext:browser-shims",
    enforce: "pre",
    resolveId: {
      filter: { id: /^\.\/image-(?:cdn|private-ip)\.js$/ },
      handler(source, importer, options) {
        if (this.environment?.config.consumer !== "client") return null;
        if (!importer || !toSlash(importer).startsWith(shimsDir)) return null;
        return this.resolve(source.replace(/\.js$/, ".browser.js"), importer, {
          ...options,
          skipSelf: true,
        });
      },
    },
  };
}

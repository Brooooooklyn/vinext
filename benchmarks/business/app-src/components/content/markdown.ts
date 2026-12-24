import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import { Marked, type Tokens } from "marked";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("typescript", typescript); // Also "ts" and "tsx"
hljs.registerLanguage("xml", xml); // The tags in "tsx"

export type Heading = { id: string; text: string };

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const marked = new Marked({
  gfm: true,
  renderer: {
    code({ text, lang = "" }) {
      const language = lang.split(/\s/)[0];
      const html = hljs.getLanguage(language)
        ? hljs.highlight(text, { language }).value
        : escapeHtml(text);
      return `<pre><code class="hljs language-${slugify(language) || "text"}">${html}</code></pre>\n`;
    },
    heading({ tokens, depth, text }) {
      const content = this.parser.parseInline(tokens);
      return `<h${depth} id="${slugify(text)}">${content}</h${depth}>\n`;
    },
  },
});

/**
 * Markdown as HTML with highlighted code, and its second-level headings for a table of contents.
 * The first-level heading is left out, because the page shows the article's title itself. The HTML
 * is not sanitised: only the editors of our own CMS write this markdown.
 */
export function renderMarkdown(markdown: string): { html: string; headings: Heading[] } {
  const tokens = marked
    .lexer(markdown)
    .filter((token) => token.type !== "heading" || token.depth !== 1);
  const headings = tokens
    .filter((token): token is Tokens.Heading => token.type === "heading" && token.depth === 2)
    .map(({ text }) => ({ id: slugify(text), text }));
  return { html: marked.parser(tokens), headings };
}

import { formatDate } from "@/components/admin/format";
import type { Article } from "@/lib/types";
import { CopyLinkButton } from "./CopyLinkButton";
import { renderMarkdown } from "./markdown";

export function ArticleView({ article }: { article: Article }) {
  const { html, headings } = renderMarkdown(article.markdown);
  return (
    <article className="article" data-testid="blog-article">
      <header className="page-header">
        <ul className="article-tags">
          {article.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
        <h1>{article.title}</h1>
        <p>
          {article.author.name}, {article.author.role} ·{" "}
          <time dateTime={article.publishedAt}>{formatDate(article.publishedAt)}</time> ·{" "}
          {article.readingMinutes} min read
        </p>
        <CopyLinkButton />
      </header>
      <nav className="article-toc" aria-label="In this article">
        <ol>
          {headings.map(({ id, text }) => (
            <li key={id}>
              <a href={`#${id}`}>{text}</a>
            </li>
          ))}
        </ol>
      </nav>
      <div
        className="prose"
        data-testid="article-body"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </article>
  );
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArticleView } from "@/components/content/ArticleView";
import "@/components/content/content.css";
import { fetchArticle } from "@/lib/backend";
import "highlight.js/styles/github.css";

// Editors expect to see a change at once, so the article is loaded and rendered for each request.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

/** React makes one request for equal GETs of one render, so the metadata and the page share it. */
const loadArticle = (slug: string) => fetchArticle(slug, { cache: "no-store" });

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const article = await loadArticle((await params).slug);
  if (!article) return { title: "Article not found" };
  return {
    title: article.title,
    description: article.excerpt,
    openGraph: {
      type: "article",
      title: article.title,
      description: article.excerpt,
      publishedTime: article.publishedAt,
      authors: [article.author.name],
      tags: article.tags,
    },
  };
}

export default async function BlogPostPage({ params }: Props) {
  const article = await loadArticle((await params).slug);
  if (!article) notFound();
  return (
    <div className="container page content" data-testid="blog-page">
      <ArticleView article={article} />
    </div>
  );
}

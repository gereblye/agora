import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { THREAD_CATEGORIES, threadCategoryLabel } from "@/lib/constants";
import { rankBySimilarity } from "@/lib/similarity";
import { timeAgo } from "@/lib/time";
import { Pill, SectionTitle } from "@/components/ui";
import { NewThreadForm } from "@/components/NewThreadForm";

export const metadata = { title: "Discussion — Agora" };

type Search = { q?: string; cat?: string };

function excerpt(text: string, n = 160): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

export default async function DiscussBoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Search>;
}) {
  const { id } = await params;
  const { q = "", cat = "" } = await searchParams;
  const query = q.trim();
  const category = THREAD_CATEGORIES.some((c) => c.id === cat) ? cat : "";

  const statement = await prisma.statement.findUnique({
    where: { id },
    select: { id: true, canonicalText: true },
  });
  if (!statement) notFound();

  const threads = await prisma.thread.findMany({
    where: { statementId: id, ...(category ? { category } : {}) },
    include: {
      createdBy: { select: { handle: true } },
      posts: { orderBy: { createdAt: "asc" }, include: { author: { select: { handle: true } } } },
    },
    orderBy: { createdAt: "desc" },
  });

  const enriched = threads.map((t) => {
    const opening = t.posts[0];
    const last = t.posts[t.posts.length - 1];
    return {
      id: t.id,
      title: t.title,
      category: t.category,
      author: t.createdBy?.handle ?? "anon",
      openingBody: opening?.body ?? "",
      replyCount: Math.max(0, t.posts.length - 1),
      lastActivity: last?.createdAt ?? t.createdAt,
      lastHandle: last?.author?.handle ?? t.createdBy?.handle ?? "anon",
      // Field the similarity ranker keys off.
      canonicalText: `${t.title} ${opening?.body ?? ""}`,
    };
  });

  const visible = query
    ? rankBySimilarity(query, enriched, { limit: enriched.length, threshold: 0.08 })
    : enriched;

  const filterHref = (nextCat: string) => {
    const sp = new URLSearchParams();
    if (query) sp.set("q", query);
    if (nextCat) sp.set("cat", nextCat);
    const qs = sp.toString();
    return `/statements/${id}/discuss${qs ? `?${qs}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link href={`/statements/${id}`} className="text-sm text-muted hover:text-ink">
          ← Back to statement
        </Link>
        <h1 className="serif mt-2 text-2xl font-bold leading-tight">Discussion board</h1>
        <p className="mt-1 text-sm text-muted">
          On <span className="italic">“{statement.canonicalText}”</span>
        </p>
      </div>

      {/* Search bar — server-side, works without JS. */}
      <form method="get" className="flex gap-2">
        {category && <input type="hidden" name="cat" value={category} />}
        <input
          name="q"
          defaultValue={query}
          placeholder="Search threads…"
          className="flex-1 rounded-md border border-line bg-surface px-3 py-2 text-sm"
        />
        <button className="rounded-md border border-line bg-surface px-4 py-2 text-sm hover:border-accent">
          Search
        </button>
        {query && (
          <Link
            href={filterHref(category)}
            className="flex items-center rounded-md px-3 py-2 text-sm text-muted hover:text-ink"
          >
            Clear
          </Link>
        )}
      </form>

      {/* Category filter */}
      <div className="flex flex-wrap gap-2 text-sm">
        <Link
          href={filterHref("")}
          className={`rounded-full border px-3 py-1 ${
            category === "" ? "border-accent text-accent" : "border-line text-muted hover:text-ink"
          }`}
        >
          All
        </Link>
        {THREAD_CATEGORIES.map((c) => (
          <Link
            key={c.id}
            href={filterHref(c.id)}
            className={`rounded-full border px-3 py-1 ${
              category === c.id ? "border-accent text-accent" : "border-line text-muted hover:text-ink"
            }`}
          >
            {c.label}
          </Link>
        ))}
      </div>

      <NewThreadForm statementId={id} defaultCategory={category || undefined} />

      <section>
        <SectionTitle>
          {query
            ? `${visible.length} ${visible.length === 1 ? "match" : "matches"}`
            : `${visible.length} ${visible.length === 1 ? "thread" : "threads"}`}
        </SectionTitle>
        <div className="space-y-3">
          {visible.length === 0 && (
            <p className="text-sm text-muted">
              {query
                ? "No threads match your search."
                : category
                  ? "No threads in this category yet — start one above."
                  : "No discussion yet — be the first to start a thread."}
            </p>
          )}
          {visible.map((t) => (
            <Link
              key={t.id}
              href={`/statements/${id}/discuss/${t.id}`}
              className="block rounded-lg border border-line bg-surface p-4 transition-colors hover:border-accent"
            >
              <div className="mb-1 flex items-center gap-2">
                <Pill tone="accent">{threadCategoryLabel(t.category)}</Pill>
                <h3 className="font-medium">{t.title}</h3>
              </div>
              <p className="text-sm text-muted">{excerpt(t.openingBody)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 text-xs text-muted">
                <span>@{t.author}</span>
                <span>·</span>
                <span>
                  {t.replyCount} {t.replyCount === 1 ? "reply" : "replies"}
                </span>
                <span>·</span>
                <span>active {timeAgo(t.lastActivity)}</span>
              </div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

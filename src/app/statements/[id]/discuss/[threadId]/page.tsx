import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { threadCategoryLabel } from "@/lib/constants";
import { timeAgo } from "@/lib/time";
import { Pill } from "@/components/ui";
import { ReplyForm } from "@/components/ReplyForm";

export const metadata = { title: "Thread — Agora" };

export default async function ThreadPage({
  params,
}: {
  params: Promise<{ id: string; threadId: string }>;
}) {
  const { id, threadId } = await params;

  const thread = await prisma.thread.findUnique({
    where: { id: threadId },
    include: {
      statement: { select: { id: true, canonicalText: true } },
      // Tie-break on id so the opening post (posts[0]) is deterministic even when
      // posts share a createdAt timestamp (e.g. seeded in one batch).
      posts: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { author: { select: { handle: true } } },
      },
    },
  });
  // Guard against a thread id that doesn't belong to this statement's URL.
  if (!thread || thread.statementId !== id) notFound();

  const [opening, ...replies] = thread.posts;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          href={`/statements/${id}/discuss`}
          className="text-sm text-muted hover:text-ink"
        >
          ← Back to discussion board
        </Link>
        <div className="mt-2 flex items-center gap-2">
          <Pill tone="accent">{threadCategoryLabel(thread.category)}</Pill>
          <h1 className="serif text-2xl font-bold leading-tight">{thread.title}</h1>
        </div>
        <p className="mt-1 text-sm text-muted">
          on{" "}
          <Link href={`/statements/${thread.statement.id}`} className="underline hover:text-ink">
            “{thread.statement.canonicalText}”
          </Link>
        </p>
      </div>

      {/* Opening post */}
      {opening && (
        <article className="rounded-lg border border-line bg-surface p-4">
          <div className="mb-2 flex items-center gap-2 text-xs text-muted">
            <span className="font-medium text-ink">@{opening.author?.handle ?? "anon"}</span>
            <span>·</span>
            <span>{timeAgo(opening.createdAt)}</span>
            <Pill tone="neutral">original post</Pill>
          </div>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{opening.body}</p>
        </article>
      )}

      {/* Replies */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-muted">
          {replies.length} {replies.length === 1 ? "reply" : "replies"}
        </h2>
        {replies.map((p) => (
          <article key={p.id} className="rounded-lg border border-line bg-surface p-4">
            <div className="mb-2 flex items-center gap-2 text-xs text-muted">
              <span className="font-medium text-ink">@{p.author?.handle ?? "anon"}</span>
              <span>·</span>
              <span>{timeAgo(p.createdAt)}</span>
            </div>
            <p className="whitespace-pre-wrap text-sm leading-relaxed">{p.body}</p>
          </article>
        ))}
        {replies.length === 0 && (
          <p className="text-sm text-muted">No replies yet — add the first one below.</p>
        )}
      </section>

      {/* Reply composer */}
      <section className="border-t border-line pt-5">
        <h2 className="mb-2 text-sm font-semibold">Add a reply</h2>
        <ReplyForm threadId={thread.id} />
      </section>
    </div>
  );
}

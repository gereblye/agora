"use client";

import { useRef, useState, useTransition } from "react";
import { addPost } from "@/lib/actions";

// Reply box for a thread. Submits to the `addPost` server action, clears the
// textarea on success, and shows a pending state while the post is saved.
export function ReplyForm({ threadId }: { threadId: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(formData: FormData) {
    const body = String(formData.get("body") ?? "").trim();
    if (!body) return;
    startTransition(async () => {
      try {
        await addPost(formData);
        if (ref.current) ref.current.value = "";
        setError(null);
      } catch {
        setError("Could not post your reply. Try again.");
      }
    });
  }

  return (
    <form action={submit} className="space-y-2">
      <input type="hidden" name="threadId" value={threadId} />
      <textarea
        ref={ref}
        name="body"
        required
        rows={3}
        placeholder="Write a reply…"
        disabled={pending}
        className="w-full rounded-md border border-line bg-surface px-3 py-2 text-sm disabled:opacity-50"
      />
      {error && <p className="text-xs text-[var(--against)]">{error}</p>}
      <div className="flex justify-end">
        <button
          disabled={pending}
          className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {pending ? "Posting…" : "Reply"}
        </button>
      </div>
    </form>
  );
}

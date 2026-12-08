"use client";

import { useState } from "react";
import { createThread } from "@/lib/actions";
import { THREAD_CATEGORIES, DEFAULT_THREAD_CATEGORY } from "@/lib/constants";

// Collapsible composer for starting a discussion thread. Posts to the
// `createThread` server action, which redirects to the new thread.
export function NewThreadForm({
  statementId,
  defaultCategory = DEFAULT_THREAD_CATEGORY,
}: {
  statementId: string;
  defaultCategory?: string;
}) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="w-full rounded-lg border border-dashed border-line bg-surface p-3 text-sm text-muted hover:border-accent hover:text-ink"
      >
        + Start a new thread
      </button>
    );
  }

  return (
    <form
      action={createThread}
      className="space-y-3 rounded-lg border border-line bg-surface p-4"
    >
      <input type="hidden" name="statementId" value={statementId} />
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">New thread</h3>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-xs text-muted hover:text-ink"
        >
          Cancel
        </button>
      </div>
      <input
        name="title"
        required
        maxLength={200}
        placeholder="Thread title"
        className="w-full rounded-md border border-line px-3 py-2 text-sm"
      />
      <div className="flex flex-wrap gap-3">
        {THREAD_CATEGORIES.map((c, i) => (
          <label key={c.id} className="flex items-center gap-1.5 text-sm text-muted">
            <input
              type="radio"
              name="category"
              value={c.id}
              defaultChecked={defaultCategory ? c.id === defaultCategory : i === 0}
              className="accent-accent"
            />
            {c.label}
          </label>
        ))}
      </div>
      <textarea
        name="body"
        required
        rows={4}
        placeholder="Opening message…"
        className="w-full rounded-md border border-line px-3 py-2 text-sm"
      />
      <div className="flex justify-end">
        <button className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-white hover:opacity-90">
          Post thread
        </button>
      </div>
    </form>
  );
}

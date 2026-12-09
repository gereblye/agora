"use client";

import type { PredicateSet } from "@/lib/recommend";

// The predicate-set recommender's panel (docs/PLAN.md §9). From the conclusion's
// plain-English text, SmolLM2 (or the offline heuristic) proposes a logical
// vocabulary — predicate signatures and constants. Each is a chip the author
// clicks to drop a ready-made skeleton into the formalization field, nudging a
// consistent, shared vocabulary (reused names are what let the resolution engine
// unify the conclusion with its premises). It's scaffolding, never authoritative.

// A click yields the exact text to splice into the formalization field: a
// predicate becomes a call with fresh variables (Mortal → "Mortal(x)",
// Loves → "Loves(x, y)"; a 0-arity atom stays bare), a constant its own name.
export function predicateSnippet(name: string, arity: number): string {
  if (arity <= 0) return name;
  const vars = ["x", "y", "z", "w"].slice(0, arity);
  return `${name}(${vars.join(", ")})`;
}

export function PredicateSuggestions({
  set,
  loading,
  onInsert,
}: {
  set: PredicateSet | null;
  loading: boolean;
  onInsert: (snippet: string) => void;
}) {
  // Nothing to show and nothing loading — stay out of the way entirely.
  if (!loading && (!set || (!set.predicates.length && !set.constants.length))) return null;

  return (
    <div className="mt-2 rounded-lg border border-line bg-[var(--bg)] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">Suggested predicates</span>
        {loading ? (
          <span className="text-xs text-muted">Recommending…</span>
        ) : (
          set && (
            <span className="text-xs text-muted">
              {set.source === "llm" ? "from SmolLM2" : "from sentence patterns"} — click to insert
            </span>
          )
        )}
      </div>

      {set && (set.predicates.length > 0 || set.constants.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {set.predicates.map((p) => (
            <button
              key={`p-${p.name}`}
              type="button"
              title={p.gloss}
              onClick={() => onInsert(predicateSnippet(p.name, p.arity))}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 font-mono text-xs hover:border-accent"
            >
              {predicateSnippet(p.name, p.arity)}
              <span className="font-sans text-[10px] text-muted">{p.gloss}</span>
            </button>
          ))}
          {set.constants.map((c) => (
            <button
              key={`c-${c.name}`}
              type="button"
              title={c.gloss}
              onClick={() => onInsert(c.name)}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 font-mono text-xs hover:border-accent"
            >
              {c.name}
              <span className="font-sans text-[10px] text-muted">{c.gloss}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

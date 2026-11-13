"use client";

import { useMemo } from "react";
import type { NlArgument } from "@/lib/recommend";
import type { FilledPremise } from "@/components/PremiseSuggestions";
import { montagueFormalize } from "@/lib/logic/montague";

// The natural-language argument recommender's panel (docs/PLAN.md §9). This is
// the builder's "natural language mode": from the conclusion's plain English,
// SmolLM2 (or an offline heuristic) proposes the premises of a short, valid
// argument — in plain English. Each premise is then run through the compositional
// Montague-style parser (montague.ts), which turns the sentence into a predicate-
// logic formula when it falls in the fragment; those formulas ride along so the
// adopted argument is proof-ready, and are shown here as the parser's working.
// The author drops the whole set into the premise fields with one click and edits
// freely — the premises are a starting point, never a verified proof.
export function ArgumentSuggestions({
  argument,
  loading,
  onUse,
}: {
  argument: NlArgument | null;
  loading: boolean;
  onUse: (premises: FilledPremise[]) => void;
}) {
  // Formalize each suggested premise compositionally (null where it's outside the
  // parser's fragment). Memoized so the parse runs once per argument, not per render.
  const filled: FilledPremise[] = useMemo(
    () =>
      (argument?.premises ?? []).map((p) => ({
        text: p.text,
        formalization: montagueFormalize(p.text)?.formula ?? "",
        linkedId: null,
      })),
    [argument]
  );

  // Nothing to show and nothing loading — stay out of the way entirely.
  if (!loading && (!argument || argument.premises.length === 0)) return null;

  const use = () => {
    if (argument) onUse(filled);
  };

  return (
    <div className="mt-3 rounded-lg border border-line bg-[var(--bg)] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Suggested argument</span>
        {loading ? (
          <span className="text-xs text-muted">Recommending…</span>
        ) : (
          argument && (
            <span className="text-xs text-muted">
              {argument.source === "llm" ? "from SmolLM2" : "from sentence patterns"}
              {argument.scheme ? ` · ${argument.scheme}` : ""}
            </span>
          )
        )}
      </div>

      {argument && argument.premises.length > 0 && (
        <>
          <ol className="space-y-1.5">
            {argument.premises.map((p, j) => (
              <li key={j} className="flex gap-2">
                <span className="mt-0.5 text-xs text-muted">P{j + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-snug">{p.text}</div>
                  {filled[j]?.formalization && (
                    <div className="font-mono text-xs text-muted">{filled[j].formalization}</div>
                  )}
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              onClick={use}
              className="rounded-md border border-line px-2 py-0.5 text-xs font-medium hover:border-accent"
            >
              Use these premises
            </button>
            <span className="text-xs text-muted">
              A starting point — premises parse to logic where they can; edit freely.
            </span>
          </div>
        </>
      )}
    </div>
  );
}

// Statement recommendation seam for the argument builder.
//
// This is the single entry point the argument builder uses to get suggestions
// for a premise/conclusion field. Today it wraps the local similarity search
// (same source as the search-before-create typeahead). Later, an LLM-driven
// recommender (Cursor-tab style) slots in behind this same interface — the UI
// never calls the search endpoint directly, so swapping the source needs no
// UI rework.

export type StatementSuggestion = {
  id: string;
  canonicalText: string;
  score: number;
  topics: string[];
};

import type { RecommendationSet, MissingPremiseResult } from "./logic/reverseResolution";
import type { ProofNode } from "./logic/formula";
export type { RecommendationSet, MissingPremiseResult };

// What the builder's suggestion panel renders. Mirrors MissingPremiseResult but
// is always shaped with a `sets` array (empty when there's nothing to list), so
// the panel can read one field regardless of status:
//   - "incomplete" → `sets` are completions (or blank-slate suggestions)
//   - "valid"      → the premises already entail the conclusion; `proofNodes`
//                    previews the proof and `sets` is empty
//   - "empty"/"unparseable" → nothing to show
export type PremiseAdvice = {
  status: MissingPremiseResult["status"];
  sets: RecommendationSet[];
  proofNodes?: ProofNode[];
};

import type { FormalizationSuggestion } from "./logic/formalize";
export type { FormalizationSuggestion };

import type { PredicateSet } from "./logic/predicates";
export type { PredicateSet };

import type { NlArgument } from "./logic/argumentHeuristic";
export type { NlArgument };

export type RecommendOptions = {
  signal?: AbortSignal;
  exclude?: string; // statement id to omit from results
};

// Fetches ranked existing statements similar to `query`. Returns [] for short
// queries (mirrors the API's own 3-char floor).
export async function recommendStatements(
  query: string,
  opts: RecommendOptions = {}
): Promise<StatementSuggestion[]> {
  const q = query.trim();
  if (q.length < 3) return [];

  const params = new URLSearchParams({ q });
  if (opts.exclude) params.set("exclude", opts.exclude);

  const res = await fetch(`/api/statements/search?${params.toString()}`, {
    signal: opts.signal,
  });
  if (!res.ok) return [];
  const data = await res.json();
  return (data.results ?? []) as StatementSuggestion[];
}

// Premise recommender for the argument builder. Given the conclusion's
// formalization (and optional natural-language text), returns verified premise
// sets that deductively entail it.
//
// When `premises` (the formalizations the author has already written) are passed,
// it switches to abductive gap-filling: the result's `status` says whether the
// argument is already valid, and when it isn't, `sets` are the *missing* clauses
// that would complete the proof. With no premises it behaves as the blank-slate
// recommender. Like recommendStatements, the UI goes through this seam rather
// than hitting the route directly — the proving stays server-side
// (src/app/api/arguments/premises). An empty/unparseable formula yields an empty
// advice object.
export async function recommendPremises(
  formula: string,
  text?: string,
  opts: { signal?: AbortSignal; premises?: string[] } = {}
): Promise<PremiseAdvice> {
  const f = formula.trim();
  if (!f) return { status: "empty", sets: [] };

  const params = new URLSearchParams({ formula: f });
  if (text?.trim()) params.set("text", text.trim());
  for (const p of opts.premises ?? []) {
    const t = p.trim();
    if (t) params.append("premise", t);
  }

  const res = await fetch(`/api/arguments/premises?${params.toString()}`, {
    signal: opts.signal,
  });
  if (!res.ok) return { status: "empty", sets: [] };
  const data = await res.json();
  return {
    status: (data.status ?? "incomplete") as MissingPremiseResult["status"],
    sets: (data.sets ?? []) as RecommendationSet[],
    proofNodes: data.proofNodes as ProofNode[] | undefined,
  };
}

// Natural-language → candidate formula authoring aid (docs/PLAN.md §9). Posts the
// conclusion's plain-English text and gets back a parseable formula (from Claude,
// or an offline heuristic) to seed the formalization field — always reviewed and
// editable by the author. Returns null when nothing parseable could be produced.
// POST keeps the claim text out of the URL and the engine/key server-side.
export async function suggestFormalization(
  text: string,
  opts: { signal?: AbortSignal } = {}
): Promise<FormalizationSuggestion | null> {
  const t = text.trim();
  if (!t) return null;

  const res = await fetch("/api/formalize", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: t }),
    signal: opts.signal,
  });
  if (!res.ok) return null;
  const data = await res.json();
  return (data.suggestion ?? null) as FormalizationSuggestion | null;
}

// Predicate-set recommender (docs/PLAN.md §9). Posts the conclusion's plain-
// English text and gets back a suggested logical vocabulary — predicate
// signatures + constants — to seed the formalization (from SmolLM2, or an offline
// heuristic). Like suggestFormalization it goes through this seam rather than
// hitting the route directly, keeping the model call and HF token server-side.
// Returns null when no in-grammar symbols could be produced.
export async function recommendPredicates(
  text: string,
  opts: { signal?: AbortSignal } = {}
): Promise<PredicateSet | null> {
  const t = text.trim();
  if (!t) return null;

  const res = await fetch("/api/predicates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: t }),
    signal: opts.signal,
  });
  if (!res.ok) return null;
  const data = await res.json();
  return (data.predicateSet ?? null) as PredicateSet | null;
}

// Natural-language argument recommender (docs/PLAN.md §9). The "natural language
// mode" of the builder: posts the conclusion's plain-English text and gets back
// the premises of a short, deductively valid argument for it — in plain English,
// with no formalization required (from SmolLM2, or an offline heuristic scaffold).
// Like the other recommenders it goes through this seam rather than hitting the
// route directly, keeping the model call and HF token server-side. Returns null
// when no premises could be produced.
export async function recommendArgument(
  text: string,
  opts: { signal?: AbortSignal } = {}
): Promise<NlArgument | null> {
  const t = text.trim();
  if (!t) return null;

  const res = await fetch("/api/argument", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: t }),
    signal: opts.signal,
  });
  if (!res.ok) return null;
  const data = await res.json();
  return (data.argument ?? null) as NlArgument | null;
}

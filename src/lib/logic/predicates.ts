import "server-only";

import {
  heuristicPredicateSet,
  sanitize,
  type PredicateSet,
  type PredicateSig,
  type ConstantSig,
} from "./predicateHeuristic";

export type { PredicateSet, PredicateSig, ConstantSig };

// Predicate-set recommender for the argument builder (docs/PLAN.md §9).
//
// Given a conclusion in plain English, propose the *logical vocabulary* the
// author should formalize it (and its premises) with: a small set of predicate
// signatures (CamelCase name + arity) and individual constants, each with a
// short gloss. It's an authoring aid — the author clicks symbols into the
// formalization field and edits freely — so a consistent, shared vocabulary is
// nudged rather than imposed. Reusing the same predicate names across a
// conclusion and its premises is what lets the resolution engine unify them, so
// a good vocabulary up front is what makes the reverse-resolution recommender
// (reverseResolution.ts) able to find proofs at all.
//
// Two sources, in order:
//   1. HuggingFaceTB/SmolLM2-1.7B via the HF Inference API, when HF_API_TOKEN is
//      set. A small, fast model is enough for this narrow extraction task.
//   2. The offline heuristic (predicateHeuristic.ts): run the deterministic
//      formalizer and read the symbols back out of the parsed formula, so the aid
//      still works with no token / in a dev environment.
// Either way every predicate/constant name is validated against the grammar the
// engines parse; anything malformed is dropped. An empty result returns null.
//
// This module is the server-only shell (the model call + the HF token live here
// and never cross into the client bundle); the pure logic is in
// predicateHeuristic.ts.

export async function recommendPredicateSet(text: string): Promise<PredicateSet | null> {
  const nl = text.trim();
  if (!nl) return null;

  if (process.env.HF_API_TOKEN || process.env.HUGGINGFACE_API_TOKEN) {
    try {
      const set = await llmPredicateSet(nl);
      if (set && (set.predicates.length || set.constants.length)) return set;
    } catch {
      // Network / cold-start / quota / parse failure — fall through to offline.
    }
  }

  return heuristicPredicateSet(nl);
}

// ---------- SmolLM2 path (HuggingFace Inference API) ----------

const MODEL = process.env.PREDICATE_MODEL || "HuggingFaceTB/SmolLM2-1.7B";
// The classic serverless endpoint; override for a dedicated/Inference Endpoint.
const HF_URL = process.env.HF_INFERENCE_URL || `https://api-inference.huggingface.co/models/${MODEL}`;

// Few-shot prompt tuned for a small base model: demonstrate the exact JSON shape
// a few times, then leave the final `JSON:` dangling so the model completes it.
function buildPrompt(nl: string): string {
  const shots = [
    {
      claim: "All men are mortal.",
      json: '{"predicates":[{"name":"Man","arity":1,"gloss":"x is a man"},{"name":"Mortal","arity":1,"gloss":"x is mortal"}],"constants":[]}',
    },
    {
      claim: "Socrates is mortal.",
      json: '{"predicates":[{"name":"Mortal","arity":1,"gloss":"x is mortal"}],"constants":[{"name":"socrates","gloss":"Socrates"}]}',
    },
    {
      claim: "Alice loves Bob.",
      json: '{"predicates":[{"name":"Loves","arity":2,"gloss":"x loves y"}],"constants":[{"name":"alice","gloss":"Alice"},{"name":"bob","gloss":"Bob"}]}',
    },
    {
      claim: "If it rains, the ground is wet.",
      json: '{"predicates":[{"name":"Raining","arity":0,"gloss":"it is raining"},{"name":"GroundWet","arity":0,"gloss":"the ground is wet"}],"constants":[]}',
    },
  ];
  const header =
    "Extract the logical vocabulary of each claim for an argument-mapping tool. " +
    "List the predicates (CamelCase name; arity 0 for a whole-clause atom, 1 for a property, 2+ for a relation) " +
    "and the individual constants (lowercase, underscores for multi-word names). " +
    "Reply with a single line of JSON only.";
  const body = shots.map((s) => `Claim: "${s.claim}"\nJSON: ${s.json}`).join("\n\n");
  return `${header}\n\n${body}\n\nClaim: "${nl}"\nJSON:`;
}

async function llmPredicateSet(nl: string): Promise<PredicateSet | null> {
  const token = process.env.HF_API_TOKEN || process.env.HUGGINGFACE_API_TOKEN;
  const res = await fetch(HF_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      inputs: buildPrompt(nl),
      parameters: {
        max_new_tokens: 256,
        temperature: 0.1,
        do_sample: false,
        return_full_text: false,
      },
      // Avoid a hard failure on the model's first (cold) load.
      options: { wait_for_model: true },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;

  const data: unknown = await res.json();
  const generated = readGeneratedText(data);
  if (!generated) return null;

  const parsed = parsePredicateSetJson(generated);
  if (!parsed) return null;
  return { ...parsed, source: "llm" };
}

// HF text-generation returns [{ generated_text }]; be tolerant of either shape.
function readGeneratedText(data: unknown): string | null {
  if (Array.isArray(data) && data[0] && typeof data[0] === "object") {
    const g = (data[0] as { generated_text?: unknown }).generated_text;
    if (typeof g === "string") return g;
  }
  if (data && typeof data === "object") {
    const g = (data as { generated_text?: unknown }).generated_text;
    if (typeof g === "string") return g;
  }
  return null;
}

// Pull the first balanced {...} object out of the completion and validate it.
// The model may run on past the first line into the next few-shot turn, so we
// stop at the first complete object rather than JSON.parse-ing the whole string.
function parsePredicateSetJson(
  raw: string
): { predicates: PredicateSig[]; constants: ConstantSig[] } | null {
  const start = raw.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let end = -1;
  for (let i = start; i < raw.length; i++) {
    if (raw[i] === "{") depth++;
    else if (raw[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;

  let obj: unknown;
  try {
    obj = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;

  const rawPreds = Array.isArray((obj as { predicates?: unknown }).predicates)
    ? (obj as { predicates: unknown[] }).predicates
    : [];
  const rawConsts = Array.isArray((obj as { constants?: unknown }).constants)
    ? (obj as { constants: unknown[] }).constants
    : [];

  return sanitize(
    rawPreds
      .map((p) => {
        if (!p || typeof p !== "object") return null;
        const name = String((p as { name?: unknown }).name ?? "");
        const arityRaw = (p as { arity?: unknown }).arity;
        const arity = Number.isFinite(Number(arityRaw)) ? Math.trunc(Number(arityRaw)) : 0;
        const gloss = String((p as { gloss?: unknown }).gloss ?? "");
        return { name, arity, gloss };
      })
      .filter((p): p is PredicateSig => p !== null),
    rawConsts
      .map((c) => {
        if (!c || typeof c !== "object") return null;
        const name = String((c as { name?: unknown }).name ?? "");
        const gloss = String((c as { gloss?: unknown }).gloss ?? "");
        return { name, gloss };
      })
      .filter((c): c is ConstantSig => c !== null)
  );
}

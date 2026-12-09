import "server-only";

import {
  heuristicArgument,
  sanitizePremises,
  MAX_PREMISES,
  type NlArgument,
} from "./argumentHeuristic";

export type { NlArgument, NlPremise } from "./argumentHeuristic";

// Natural-language argument recommender for the argument builder (docs/PLAN.md §9).
//
// Given a conclusion in plain English, propose the *premises* of a short,
// deductively valid argument for it — in plain English, no formalization needed.
// It's the natural-language sibling of the reverse-resolution recommender: that
// one derives verified formal premise sets from the conclusion's *formula*; this
// one asks a small language model straight from the sentence, so an author who
// hasn't (or won't) formalize still gets a ready-to-edit scaffold. The premises
// are a starting point, never authoritative — the author edits them in the
// builder, and only a later formalization (optional) can make validity provable.
//
// Two sources, in order:
//   1. HuggingFaceTB/SmolLM2-1.7B via the HF Inference API, when HF_API_TOKEN is
//      set — the same small, fast model the predicate recommender uses.
//   2. The offline heuristic (argumentHeuristic.ts): a deterministic scaffold
//      (syllogism or modus ponens) read off the conclusion's sentence shape, so
//      the mode still works with no token / in a dev environment.
// Either way the premise list is validated (non-empty, bounded) before it is
// returned; an empty result returns null.
//
// This module is the server-only shell — the model call and the HF token live
// here and never cross into the client bundle; the pure logic is in
// argumentHeuristic.ts.

export async function recommendArgument(text: string): Promise<NlArgument | null> {
  const nl = text.trim();
  if (!nl) return null;

  if (process.env.HF_API_TOKEN || process.env.HUGGINGFACE_API_TOKEN) {
    try {
      const arg = await llmArgument(nl);
      if (arg && arg.premises.length) return arg;
    } catch {
      // Network / cold-start / quota / parse failure — fall through to offline.
    }
  }

  return heuristicArgument(nl);
}

// ---------- SmolLM2 path (HuggingFace Inference API) ----------

const MODEL = process.env.ARGUMENT_MODEL || process.env.PREDICATE_MODEL || "HuggingFaceTB/SmolLM2-1.7B";
// The classic serverless endpoint; override for a dedicated/Inference Endpoint.
const HF_URL = process.env.HF_INFERENCE_URL || `https://api-inference.huggingface.co/models/${MODEL}`;

// Few-shot prompt tuned for a small base model: demonstrate the exact JSON shape
// a few times, then leave the final `JSON:` dangling so the model completes it.
function buildPrompt(nl: string): string {
  const shots = [
    {
      conclusion: "Socrates is mortal.",
      json: '{"scheme":"syllogism","premises":["All men are mortal.","Socrates is a man."]}',
    },
    {
      conclusion: "The ground is wet.",
      json: '{"scheme":"modus ponens","premises":["If it is raining, then the ground is wet.","It is raining."]}',
    },
    {
      conclusion: "The streets are flooded.",
      json: '{"scheme":"modus ponens","premises":["If it rains heavily, the streets flood.","It is raining heavily."]}',
    },
    {
      conclusion: "Dogs are loyal.",
      json: '{"scheme":"syllogism","premises":["All domesticated pack animals are loyal.","Dogs are domesticated pack animals."]}',
    },
  ];
  const header =
    "Suggest the premises of a short, deductively valid argument for the given conclusion, " +
    "for an argument-mapping tool. Give two or three premises in plain English that together " +
    "entail the conclusion, and name the inference scheme if one fits. " +
    "Reply with a single line of JSON only.";
  const body = shots.map((s) => `Conclusion: "${s.conclusion}"\nJSON: ${s.json}`).join("\n\n");
  return `${header}\n\n${body}\n\nConclusion: "${nl}"\nJSON:`;
}

async function llmArgument(nl: string): Promise<NlArgument | null> {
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
        temperature: 0.2,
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

  const parsed = parseArgumentJson(generated);
  if (!parsed || !parsed.premises.length) return null;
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
function parseArgumentJson(raw: string): { scheme: string; premises: { text: string }[] } | null {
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

  const scheme = String((obj as { scheme?: unknown }).scheme ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  const rawPremises = Array.isArray((obj as { premises?: unknown }).premises)
    ? ((obj as { premises: unknown[] }).premises).slice(0, MAX_PREMISES)
    : [];

  return { scheme, premises: sanitizePremises(rawPremises) };
}

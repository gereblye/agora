import { NextResponse } from "next/server";
import { recommendPredicateSet } from "@/lib/logic/predicates";

// POST /api/predicates   { text: string }  ->  { predicateSet: PredicateSet | null }
//
// Predicate-set recommender for the argument builder (docs/PLAN.md §9): from the
// conclusion's plain-English text, propose a logical vocabulary (predicate
// signatures + constants) to formalize it with. POST (not GET) so the claim text
// stays out of the URL and the SmolLM2 call + HF token never cross into the
// client bundle — the model runs only here. A null set means neither SmolLM2 nor
// the offline heuristic produced any in-grammar symbols.
export async function POST(req: Request) {
  let text = "";
  try {
    const body = await req.json();
    text = String(body?.text ?? "");
  } catch {
    // malformed body — treated as empty text below
  }
  text = text.slice(0, 1000);

  const predicateSet = await recommendPredicateSet(text);
  return NextResponse.json({ predicateSet });
}

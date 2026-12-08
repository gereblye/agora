import { NextResponse } from "next/server";
import { synthesizeMissingPremises } from "@/lib/logic/reverseResolution";

// GET /api/arguments/premises?formula=...&text=...&premise=...&premise=...
//
// Premise recommender for the argument builder (docs/PLAN.md §6, §9). Two modes,
// chosen by whether any `premise` formulas are supplied:
//
//  - none        → blank-slate reverse resolution: verified premise sets that
//                  entail the conclusion from scratch. Returns `{ sets }`.
//  - one or more → abductive gap-filling: treats the conclusion as a goal the
//                  author's existing (formalized) premises don't yet reach, and
//                  returns the *missing* clauses that would close the proof —
//                  or reports the argument is already valid. Returns the full
//                  `{ status, sets?, proofNodes? }` discriminated result.
//
// The heavy proving stays server-side; the builder calls this through
// src/lib/recommend.ts. Unparseable/empty inputs degrade to a quiet result
// rather than an error.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const formula = (searchParams.get("formula") ?? "").trim();
  const text = (searchParams.get("text") ?? "").trim() || undefined;
  const premises = searchParams
    .getAll("premise")
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 24); // bound: pathological inputs can't fan the synthesizer out

  // Guard against pathological inputs before the bounded synthesizer runs.
  if (!formula || formula.length > 500 || premises.some((p) => p.length > 500)) {
    return NextResponse.json({ status: "empty", sets: [] });
  }

  // One entry point covers both modes: with no premises it synthesizes blank-
  // slate sets; with premises it fills the gap (or reports already-valid).
  const result = synthesizeMissingPremises(premises, formula, text);
  // Always expose a `sets` array so older callers reading `data.sets` keep working.
  const sets = result.status === "incomplete" ? result.sets : [];
  return NextResponse.json({ ...result, sets });
}

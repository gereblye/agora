// Turns a candidate argument into resolution-graph metrics (docs/PLAN.md §6, §9).
//
// This is the bridge between the RL rollout and Agora's in-house prover: the
// policy (SmolLM2) proposes the *formalized premises* of an argument for a given
// conclusion, and we run the exact same resolution engine the product uses to
// check and diagram arguments. The reward is then a pure function of the proof
// graph (scoring.ts) — never of an LLM judge — so the signal is deterministic,
// cheap, and faithful to what the app will actually prove.
//
// We reuse the pure logic modules directly (no Next, no DB, no "server-only"
// boundary in this chain), picking propositional vs. first-order automatically
// the same way the recommender's verifier does.

import { verifyEntails } from "../../src/lib/logic/formula";
import { isFirstOrder, normalizeNotation } from "../../src/lib/logic/notation";
import { parseFol, parseFormula } from "../../src/lib/logic/formula";

export type GraphMetrics = {
  // --- inputs, as the model produced them ---
  premiseCount: number; // raw premises the model emitted
  parsablePremises: number; // of those, how many parse in the engine's grammar
  distinctPremises: number; // "starting statements, deduplicated" (the user's signal)

  // --- proof outcome ---
  parseOk: boolean; // every premise + the conclusion parsed
  valid: boolean; // □ derived, i.e. premises ⊨ conclusion
  logic: "propositional" | "first-order" | null;

  // --- proof-graph shape (only meaningful when valid) ---
  inputClausesUsed: number; // premise/negated-goal nodes kept in the proof
  resolventClauses: number; // "clauses at the end" (the user's other signal)
  proofNodes: number; // total nodes in the derived sub-DAG
};

// Normalize a formula string for dedup: fold glyphs to ASCII (notation.ts) and
// collapse whitespace, so `∀x P(x)` and `all x  P(x)` count as one statement.
function canonical(formula: string): string {
  return normalizeNotation(formula).replace(/\s+/g, " ").trim();
}

function parses(formula: string): boolean {
  const f = formula.trim();
  if (!f) return false;
  try {
    if (isFirstOrder(f)) parseFol(f);
    else parseFormula(f);
    return true;
  } catch {
    return false;
  }
}

export function computeMetrics(premiseFormulas: string[], conclusionFormula: string): GraphMetrics {
  const premises = premiseFormulas.map((p) => (p ?? "").trim()).filter(Boolean);

  const parsable = premises.filter(parses);
  const distinct = new Set(parsable.map(canonical));

  const base: GraphMetrics = {
    premiseCount: premises.length,
    parsablePremises: parsable.length,
    distinctPremises: distinct.size,
    parseOk: false,
    valid: false,
    logic: null,
    inputClausesUsed: 0,
    resolventClauses: 0,
    proofNodes: 0,
  };

  // Every premise and the conclusion must parse before we can prove anything.
  if (!premises.length || parsable.length !== premises.length || !parses(conclusionFormula)) {
    return base;
  }
  base.parseOk = true;
  base.logic = [...premises, conclusionFormula].some(isFirstOrder) ? "first-order" : "propositional";

  const result = verifyEntails(premises, conclusionFormula);
  if (!result.valid) return base;

  base.valid = true;
  base.proofNodes = result.nodes.length;
  base.resolventClauses = result.nodes.filter((n) => n.source === "resolvent").length;
  base.inputClausesUsed = result.nodes.filter((n) => n.source !== "resolvent").length;
  return base;
}

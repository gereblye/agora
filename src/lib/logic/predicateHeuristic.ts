// Pure core of the predicate-set recommender (docs/PLAN.md §9).
//
// The offline heuristic plus the shared validation/gloss helpers the model path
// also uses. Kept free of `server-only` and any SDK so it runs in the tsx tests
// and so the sound part of the recommender — "every surfaced name is in the
// grammar the engines parse" — is exercised without a network.
//
// The server-only shell (predicates.ts) adds the SmolLM2 call and the
// source-selection on top of this.

import { extractSymbols } from "./formula";
import { heuristicFormalize } from "./formalizeHeuristic";

export type PredicateSig = {
  name: string; // CamelCase, e.g. Mortal, Loves
  arity: number; // 0 = propositional atom, 1 = property, 2+ = relation
  gloss: string; // short natural-language reading, e.g. "x is mortal"
};

export type ConstantSig = {
  name: string; // lowercase identifier, e.g. socrates, the_ground
  gloss: string; // the thing it names, e.g. "Socrates"
};

export type PredicateSet = {
  predicates: PredicateSig[];
  constants: ConstantSig[];
  source: "llm" | "heuristic";
};

export const MAX_PREDICATES = 8;
export const MAX_CONSTANTS = 8;

const PRED_NAME = /^[A-Z][A-Za-z0-9]*$/;
const CONST_NAME = /^[a-z][a-z0-9_]*$/;

// Offline path: run the deterministic formalizer and read the vocabulary back
// out of the parsed formula, so the names are in-grammar by construction.
export function heuristicPredicateSet(nl: string): PredicateSet | null {
  const formula = heuristicFormalize(nl);
  if (!formula) return null;
  const { predicates, constants } = extractSymbols(formula);

  const set = sanitize(
    predicates.map((p) => ({ name: p.name, arity: p.arity, gloss: glossForPredicate(p.name, p.arity) })),
    constants.map((name) => ({ name, gloss: glossForConstant(name) }))
  );
  if (!set.predicates.length && !set.constants.length) return null;
  return { ...set, source: "heuristic" };
}

// CamelCase → spaced words: "GroundWet" -> "ground wet".
function words(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .trim();
}

export function glossForPredicate(name: string, arity: number): string {
  const w = words(name);
  if (arity === 0) return w; // whole-clause atom reads as itself
  if (arity === 1) return `x is ${w}`;
  const vars = ["x", "y", "z", "w"].slice(0, arity).join(", ");
  return `${w}(${vars})`;
}

export function glossForConstant(name: string): string {
  const w = words(name);
  return w.charAt(0).toUpperCase() + w.slice(1);
}

// Keep only well-formed, in-grammar symbols; dedupe by name; cap the counts and
// fill a gloss where the source left one blank. Shared by both the heuristic and
// the model path so the UI never sees a name the engine would reject.
export function sanitize(
  predicates: PredicateSig[],
  constants: ConstantSig[]
): { predicates: PredicateSig[]; constants: ConstantSig[] } {
  const seenP = new Set<string>();
  const preds: PredicateSig[] = [];
  for (const p of predicates) {
    const name = p.name.trim();
    if (!PRED_NAME.test(name) || seenP.has(name)) continue;
    const arity = Number.isInteger(p.arity) && p.arity >= 0 && p.arity <= 4 ? p.arity : 0;
    seenP.add(name);
    preds.push({ name, arity, gloss: p.gloss.trim() || glossForPredicate(name, arity) });
    if (preds.length >= MAX_PREDICATES) break;
  }

  const seenC = new Set<string>();
  const consts: ConstantSig[] = [];
  for (const c of constants) {
    const name = c.name.trim();
    if (!CONST_NAME.test(name) || seenC.has(name)) continue;
    seenC.add(name);
    consts.push({ name, gloss: c.gloss.trim() || glossForConstant(name) });
    if (consts.length >= MAX_CONSTANTS) break;
  }

  return { predicates: preds, constants: consts };
}

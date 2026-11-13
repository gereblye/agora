// Shared parsing + verification surface over the two resolution engines.
//
// The propositional (resolution.ts) and first-order (resolutionFol.ts) provers
// each own a parser and a CNF pipeline. This module re-exports the pieces the
// reverse-resolution recommender needs and adds a single `verifyEntails` entry
// point that picks the right engine — the same dispatch argumentProof.ts uses,
// but over raw formula strings instead of a stored Argument. Every synthesized
// premise set is run back through `verifyEntails`, so the recommender only ever
// surfaces sets the real prover confirms (docs/PLAN.md §6, §9).

import { proveArgument, parseFormula, type ProofNode } from "./resolution";
import {
  proveArgumentFol,
  parseFol,
  type Formula as FolFormula,
  type Term as FolTerm,
} from "./resolutionFol";
import { isFirstOrder } from "./notation";

export { parseFormula, parseFol, isFirstOrder };
export type { FolFormula, FolTerm, ProofNode };

// Formalization level a formula sits at: 1 = propositional, 2 = predicate.
export function detectLevel(src: string): 1 | 2 {
  return isFirstOrder(src) ? 2 : 1;
}

// The logical vocabulary a formula draws on: its predicate signatures (name +
// arity) and its individual constants. Used by the predicate-set recommender to
// turn a heuristically-formalized conclusion back into a reusable vocabulary,
// and generally to read the symbols out of any parsed formula without the caller
// touching either engine's AST.
export type FormulaSymbols = {
  predicates: { name: string; arity: number }[];
  constants: string[];
};

// Collect a formula's predicate signatures and constants. Propositional atoms
// count as 0-arity predicates; a first-order 0-arg term is a constant, a term
// with args is a function whose arguments are walked through. Parse failure
// yields empty sets (the caller treats "no symbols" as "nothing to recommend").
export function extractSymbols(src: string): FormulaSymbols {
  const f = src.trim();
  const preds = new Map<string, number>(); // name -> arity (first seen wins)
  const constants = new Set<string>();
  if (!f) return { predicates: [], constants: [] };

  try {
    if (isFirstOrder(f)) {
      const walkTerm = (t: FolTerm) => {
        if (t.kind === "fun") {
          if (t.args.length === 0) constants.add(t.name);
          else t.args.forEach(walkTerm);
        }
      };
      const walk = (node: FolFormula) => {
        switch (node.t) {
          case "pred":
            if (!preds.has(node.pred)) preds.set(node.pred, node.args.length);
            node.args.forEach(walkTerm);
            return;
          case "not":
            return walk(node.f);
          case "all":
          case "exists":
            return walk(node.f);
          default:
            walk(node.l);
            walk(node.r);
        }
      };
      walk(parseFol(f));
    } else {
      const walk = (node: ReturnType<typeof parseFormula>) => {
        switch (node.t) {
          case "atom":
            if (!preds.has(node.name)) preds.set(node.name, 0);
            return;
          case "not":
            return walk(node.f);
          default:
            walk(node.l);
            walk(node.r);
        }
      };
      walk(parseFormula(f));
    }
  } catch {
    return { predicates: [], constants: [] };
  }

  return {
    predicates: [...preds].map(([name, arity]) => ({ name, arity })),
    constants: [...constants],
  };
}

export type EntailResult =
  | { valid: true; nodes: ProofNode[] }
  | { valid: false };

// Forward-checks `premises ⊨ conclusion` with the appropriate engine. A parse
// error, a countermodel, saturation, or a resource-bound `unknown` all collapse
// to `{ valid: false }` — the recommender treats anything short of a confirmed
// refutation as "do not recommend", never a false positive.
export function verifyEntails(premises: string[], conclusion: string): EntailResult {
  const firstOrder = [...premises, conclusion].some(isFirstOrder);
  try {
    if (firstOrder) {
      const r = proveArgumentFol(premises, conclusion);
      return r.valid ? { valid: true, nodes: r.nodes } : { valid: false };
    }
    const r = proveArgument(premises, conclusion);
    return r.valid ? { valid: true, nodes: r.nodes } : { valid: false };
  } catch {
    return { valid: false };
  }
}

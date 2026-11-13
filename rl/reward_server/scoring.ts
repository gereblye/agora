// The scoring function — the one place the reward is defined.
//
// *** THIS IS THE PART WE WILL REFINE TOGETHER LATER. ***
// Everything else in the framework is plumbing; the research question lives here.
// Weights come from rl/config.json (`reward`), so you can retune without code
// changes, and the shape of the function is deliberately small and readable.
//
// The two signals the user named, as a starting point:
//   1. Fewer clauses at the end  → better. A short refutation (few resolvents)
//      means the premises entail the conclusion crisply, not by a long,
//      roundabout derivation. We subtract a cost per resolvent clause, floored
//      so a one-step proof isn't punished.
//   2. More deduplicated starting statements → better. An argument that marshals
//      several *distinct* premises is richer than one that leans on a single
//      claim (or repeats itself). We reward the count of distinct premises, with
//      the dedup already done in graph.ts and a cap so it can't be farmed.
//
// Guardrails come first: an argument that doesn't parse, or has no premises, or
// fails to prove the conclusion earns a penalty — otherwise the above signals
// would reward confidently-wrong formalizations.

import type { GraphMetrics } from "./graph";

export type RewardWeights = {
  unparsable_penalty: number;
  no_premises_penalty: number;
  invalid_penalty: number;
  valid_base: number;
  starting_statement_weight: number;
  final_clause_weight: number;
  starting_statement_cap: number;
  final_clause_floor: number;
};

export type Scored = {
  reward: number;
  metrics: GraphMetrics;
  breakdown: Record<string, number>;
};

export function score(metrics: GraphMetrics, w: RewardWeights): Scored {
  const breakdown: Record<string, number> = {};
  const done = (reward: number): Scored => ({ reward, metrics, breakdown });

  if (metrics.premiseCount === 0) {
    breakdown.no_premises = w.no_premises_penalty;
    return done(w.no_premises_penalty);
  }
  if (!metrics.parseOk) {
    breakdown.unparsable = w.unparsable_penalty;
    return done(w.unparsable_penalty);
  }
  if (!metrics.valid) {
    breakdown.invalid = w.invalid_penalty;
    return done(w.invalid_penalty);
  }

  // Valid proof: base + more distinct premises − longer derivation.
  const base = w.valid_base;
  const startN = Math.min(metrics.distinctPremises, w.starting_statement_cap);
  const startBonus = w.starting_statement_weight * startN;
  const finalN = Math.max(metrics.resolventClauses, w.final_clause_floor);
  const finalCost = w.final_clause_weight * finalN;

  breakdown.valid_base = base;
  breakdown.starting_statements = startBonus;
  breakdown.final_clauses = -finalCost;

  return done(base + startBonus - finalCost);
}

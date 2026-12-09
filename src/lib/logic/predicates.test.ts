// Tests for the predicate-set recommender's deterministic core.
//
// Self-contained; run with `npm run test:predicates`. We test the pure modules
// directly — the SmolLM2 call in predicates.ts is a thin shell over this core, so
// no network (and no `server-only`) is touched here.
//
// Two invariants: (1) extractSymbols reads back exactly the predicates/constants
// a formula is built from, and (2) every name the heuristic surfaces is in the
// grammar the engines parse — so a clicked chip can never produce a formula the
// prover would reject.

import { extractSymbols } from "./formula";
import { heuristicPredicateSet } from "./predicateHeuristic";
import { predicateSnippet } from "../../components/PredicateSuggestions";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failures.push(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
}

const PRED_NAME = /^[A-Z][A-Za-z0-9]*$/;
const CONST_NAME = /^[a-z][a-z0-9_]*$/;

// ---- 1. extractSymbols: predicates (name + arity) and constants. ----
type Case = {
  formula: string;
  preds: [string, number][]; // expected name/arity pairs (order-insensitive)
  consts: string[];
};
const cases: Case[] = [
  { formula: "Mortal(socrates)", preds: [["Mortal", 1]], consts: ["socrates"] },
  { formula: "all x (Man(x) -> Mortal(x))", preds: [["Man", 1], ["Mortal", 1]], consts: [] },
  { formula: "Loves(alice, bob)", preds: [["Loves", 2]], consts: ["alice", "bob"] },
  { formula: "Raining -> GroundWet", preds: [["Raining", 0], ["GroundWet", 0]], consts: [] },
  { formula: "p & q", preds: [["p", 0], ["q", 0]], consts: [] },
  { formula: "~Wet(the_ground)", preds: [["Wet", 1]], consts: ["the_ground"] },
];
for (const c of cases) {
  const got = extractSymbols(c.formula);
  const gotPreds = new Map(got.predicates.map((p) => [p.name, p.arity]));
  const predsOk =
    gotPreds.size === c.preds.length && c.preds.every(([n, a]) => gotPreds.get(n) === a);
  check(`[${c.formula}] predicates`, predsOk, JSON.stringify(got.predicates));
  const constsOk =
    got.constants.length === c.consts.length &&
    c.consts.every((n) => got.constants.includes(n));
  check(`[${c.formula}] constants`, constsOk, JSON.stringify(got.constants));
}

// An unparseable formula yields empty sets, never a throw.
{
  const got = extractSymbols("all x (");
  check("unparseable -> empty", got.predicates.length === 0 && got.constants.length === 0);
}

// ---- 2. predicateSnippet shape. ----
check("snippet arity 0", predicateSnippet("Raining", 0) === "Raining");
check("snippet arity 1", predicateSnippet("Mortal", 1) === "Mortal(x)");
check("snippet arity 2", predicateSnippet("Loves", 2) === "Loves(x, y)");

// ---- 3. Heuristic recommender: in-grammar, non-empty, sound snippets. ----
const corpus = [
  "Socrates is mortal",
  "All men are mortal",
  "Alice loves Bob",
  "If it rains, the ground is wet",
  "The ground is not wet",
];
function run() {
  for (const nl of corpus) {
    const set = heuristicPredicateSet(nl);
    check(`[${nl}] recommends something`, !!set && set.predicates.length > 0, JSON.stringify(set));
    if (!set) continue;
    check(`[${nl}] source is heuristic`, set.source === "heuristic", set.source);
    for (const p of set.predicates) {
      check(`[${nl}] predicate "${p.name}" is in-grammar`, PRED_NAME.test(p.name));
      check(`[${nl}] predicate "${p.name}" has a gloss`, p.gloss.trim().length > 0);
    }
    for (const c of set.constants) {
      check(`[${nl}] constant "${c.name}" is in-grammar`, CONST_NAME.test(c.name));
    }
  }

  // Empty input -> null, never a throw.
  check("empty text -> null", heuristicPredicateSet("   ") === null);

  if (failures.length) {
    console.error(`\n${failures.length} failure(s):\n${failures.join("\n")}`);
    console.error(`\n${passed} passed, ${failures.length} failed.`);
    process.exit(1);
  }
  console.log(`✓ all ${passed} predicate-recommender checks passed.`);
}

run();

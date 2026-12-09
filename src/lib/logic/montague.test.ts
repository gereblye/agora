// Tests for the compositional (Montague-style) NL → predicate-logic parser.
//
// Self-contained; run with `npm run test:montague`. Two layers of checking:
//   1. Canonical sentences map to the exact expected formula string — this pins
//      the compositional semantics, including nested-quantifier scope.
//   2. Every produced formula is fed back through the *real* engine parser, so
//      the parser can never emit a string the prover would reject.

import { montagueFormalize } from "./montague";
import { parseFol, parseFormula, isFirstOrder } from "./formula";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failures.push(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
}

function parses(f: string): boolean {
  try {
    isFirstOrder(f) ? parseFol(f) : parseFormula(f);
    return true;
  } catch {
    return false;
  }
}

// ---- 1. Exact compositional mappings. ----
const cases: [string, string, 1 | 2][] = [
  ["Socrates is mortal", "Mortal(socrates)", 2],
  ["Socrates is a man", "Man(socrates)", 2],
  ["All men are mortal", "all x (Man(x) -> Mortal(x))", 2],
  ["Every man is mortal", "all x (Man(x) -> Mortal(x))", 2],
  ["Some men are honest", "exists x (Man(x) & Honest(x))", 2],
  ["No cats are dogs", "all x (Cat(x) -> ~Dog(x))", 2],
  ["Alice loves Bob", "Loves(alice, bob)", 2],
  ["Dogs are loyal", "all x (Dog(x) -> Loyal(x))", 2],
  ["Alice does not love Bob", "~Love(alice, bob)", 2],
  // Nested quantifiers with correct scope — the payoff of compositionality.
  ["Every man loves some woman", "all x (Man(x) -> exists y (Woman(y) & Loves(x, y)))", 2],
  ["Some woman loves every man", "exists x (Woman(x) & all y (Man(y) -> Loves(x, y)))", 2],
  // Sentential connectives.
  [
    "If Socrates is a man then Socrates is mortal",
    "Man(socrates) -> Mortal(socrates)",
    2,
  ],
  ["It is raining", "Raining", 1],
  ["It is not raining", "~Raining", 1],
];

for (const [nl, expected, lvl] of cases) {
  const got = montagueFormalize(nl);
  check(`[${nl}] -> formula`, got?.formula === expected, `got ${JSON.stringify(got?.formula)}`);
  check(`[${nl}] level`, got?.level === lvl, `got ${got?.level}`);
  check(`[${nl}] parses`, !!got && parses(got.formula), got?.formula);
  check(`[${nl}] source`, got?.source === "montague", got?.source);
}

// ---- 2. Relative clause: a hallmark of the fragment (string not pinned). ----
{
  const got = montagueFormalize("Every man who walks talks");
  check("relative clause produces a formula", !!got && parses(got.formula), got?.formula);
  check(
    "relative clause restricts the noun",
    !!got && got.formula.includes("Man(x)") && got.formula.includes("Walks(x)"),
    got?.formula
  );
}

// ---- 3. Out-of-fragment / junk returns null, never throws or bad output. ----
for (const nl of ["", "   ", "asdf qwer zxcv", "colorless green ideas sleep furiously then"]) {
  const got = montagueFormalize(nl);
  check(`[${nl || "empty"}] null or in-grammar`, got === null || parses(got.formula), JSON.stringify(got));
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.join("\n")}`);
  console.error(`\n${passed} passed, ${failures.length} failed.`);
  process.exit(1);
}
console.log(`✓ all ${passed} Montague-parser checks passed.`);

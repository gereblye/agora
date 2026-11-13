// Tests for conventional first-order notation acceptance (docs/PLAN.md §9).
//
// Self-contained; run with `npm run test:notation` (tsx, no framework). Pins that
// the parsers accept the glyph quantifiers ∀/∃ (and the `forall` alias), the glyph
// connectives, and multi-variable binders — and that each folds to the same AST /
// proof as the canonical keyword/ASCII form the suggester emits.

import { parseFol } from "./resolutionFol";
import { parseFormula } from "./resolution";
import { isFirstOrder, normalizeNotation } from "./notation";
import { verifyEntails } from "./formula";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failures.push(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
}
const parsesFol = (s: string) => {
  try {
    parseFol(s);
    return true;
  } catch {
    return false;
  }
};

// ---- 1. Glyph and alias quantifiers parse. ----
for (const s of [
  "∀x (Man(x) -> Mortal(x))",
  "∃x (Man(x) & Mortal(x))",
  "forall x (Man(x) -> Mortal(x))",
  "∀x (Man(x) → Mortal(x))", // glyph connective inside a glyph quantifier
  "¬∃x (Cat(x) ∧ Dog(x))",
  "∀x,y (Loves(x, y) -> Knows(x, y))", // multi-var, comma
  "all x, y, z (R(x, y) & R(y, z) -> R(x, z))",
]) {
  check(`parses: ${s}`, parsesFol(s));
}

// ---- 2. Glyph forms are detected as first-order. ----
check("∀ is first-order", isFirstOrder("∀x P(x)"));
check("∃ is first-order", isFirstOrder("∃x P(x)"));
check("forall is first-order", isFirstOrder("forall x P(x)"));

// ---- 3. Glyph and keyword forms fold to the same structure. ----
const same = (a: string, b: string) =>
  JSON.stringify(parseFol(a)) === JSON.stringify(parseFol(b));
check(
  "∀ ≡ all",
  same("∀x (Man(x) → Mortal(x))", "all x (Man(x) -> Mortal(x))")
);
check("∃ ≡ exists", same("∃x (Man(x) ∧ Honest(x))", "exists x (Man(x) & Honest(x))"));
check(
  "∀x,y ≡ nested all",
  same("∀x,y (Loves(x, y))", "all x (all y (Loves(x, y)))")
);

// ---- 4. The classic syllogism proves identically in glyph form. ----
{
  const keyword = verifyEntails(
    ["all x (Man(x) -> Mortal(x))", "Man(socrates)"],
    "Mortal(socrates)"
  );
  const glyph = verifyEntails(
    ["∀x (Man(x) → Mortal(x))", "Man(socrates)"],
    "Mortal(socrates)"
  );
  check("keyword syllogism valid", keyword.valid);
  check("glyph syllogism valid", glyph.valid);
}

// ---- 5. A multi-variable quantifier drives a real proof (transitivity). ----
{
  const v = verifyEntails(
    ["∀x,y,z (R(x, y) ∧ R(y, z) → R(x, z))", "R(a, b)", "R(b, c)"],
    "R(a, c)"
  );
  check("transitivity with ∀x,y,z is valid", v.valid);
}

// ---- 6. Glyph connectives work in a propositional formula too. ----
check("propositional glyphs parse", (() => {
  try {
    parseFormula("rain → wet");
    return true;
  } catch {
    return false;
  }
})());
check(
  "propositional glyph modus ponens valid",
  verifyEntails(["rain → wet", "rain"], "wet").valid
);

// ---- 7. Pure ASCII is untouched by normalization (safe no-op). ----
check(
  "ASCII unchanged",
  normalizeNotation("all x (Man(x) -> Mortal(x))") === "all x (Man(x) -> Mortal(x))"
);

// ---- report ----
console.log(`\n${passed} checks passed, ${failures.length} failed.`);
if (failures.length) {
  console.log(failures.join("\n"));
  process.exit(1);
}
console.log("All notation checks passed. ✓");

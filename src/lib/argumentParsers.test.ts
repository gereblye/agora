// Tests for the three-parser comparison on the arguments page (docs/PLAN.md §9).
//
// Self-contained; run with `npm run test:parsers` (tsx, no framework). Pins that
// runAllParsers resolves each parser independently: the propositional and
// first-order parsers read the stored formalizations, Montague derives one from
// the natural-language text, and a reading outside a parser's grammar degrades to
// a parse failure / incomplete verdict instead of poisoning the others.

import { runAllParsers, type ParserRun, type ParserId } from "./argumentParsers";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failures.push(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
}

const byId = (runs: ParserRun[], id: ParserId) => runs.find((r) => r.parser === id)!;

// ---- 1. Propositional modus ponens with stored propositional formulas. ----
{
  const runs = runAllParsers({
    conclusion: { canonicalText: "It is wet.", formalization: "wet" },
    premises: [
      { statement: { canonicalText: "If it rains it is wet.", formalization: "rain -> wet" } },
      { statement: { canonicalText: "It rains.", formalization: "rain" } },
    ],
  });
  check("runAllParsers returns three runs", runs.length === 3);
  check("prop reads modus ponens as valid", byId(runs, "propositional").verdict.kind === "valid");
  // The FOL grammar is a superset, so it accepts and proves the propositional form too.
  check("first-order accepts propositional form", byId(runs, "first-order").verdict.kind === "valid");
  // Propositional parser's output formula is the stored formalization it accepted.
  check(
    "prop surfaces the accepted formula",
    byId(runs, "propositional").conclusion.formula === "wet"
  );
}

// ---- 2. First-order syllogism: stored FOL formulas + natural-language text. ----
{
  const runs = runAllParsers({
    conclusion: { canonicalText: "Socrates is mortal.", formalization: "Mortal(socrates)" },
    premises: [
      {
        statement: {
          canonicalText: "Every man is mortal.",
          formalization: "all x (Man(x) -> Mortal(x))",
        },
      },
      { statement: { canonicalText: "Socrates is a man.", formalization: "Man(socrates)" } },
    ],
  });
  const prop = byId(runs, "propositional");
  const fol = byId(runs, "first-order");
  const mont = byId(runs, "montague");

  // The propositional grammar can't read quantifiers/predicates → every line fails,
  // so the set is incomplete rather than wrongly resolved.
  check("prop cannot parse FOL formulas", prop.verdict.kind === "incomplete");
  check("prop marks a quantified line as failed", prop.premises[0].formula === null);

  // The first-order parser reads the stored formulas and proves the syllogism.
  check("first-order proves the syllogism", fol.verdict.kind === "valid");

  // Montague derives the same formulas from the English and proves it independently.
  check("montague derives a formula from NL", mont.premises[0].formula !== null);
  check(
    "montague derives the universal",
    mont.premises[0].formula === "all x (Man(x) -> Mortal(x))"
  );
  check("montague proves the syllogism", mont.verdict.kind === "valid");
}

// ---- 3. A missing formalization makes the symbolic parsers incomplete, not errored. ----
{
  const runs = runAllParsers({
    conclusion: { canonicalText: "Socrates is mortal.", formalization: null },
    premises: [
      { statement: { canonicalText: "Every man is mortal.", formalization: "all x (Man(x) -> Mortal(x))" } },
      { statement: { canonicalText: "Socrates is a man.", formalization: "Man(socrates)" } },
    ],
  });
  const fol = byId(runs, "first-order");
  check("missing formalization → incomplete", fol.verdict.kind === "incomplete");
  check("missing formalization line flagged", fol.conclusion.error === "no formalization");
}

// ---- 4. An out-of-fragment sentence makes only Montague incomplete. ----
{
  const runs = runAllParsers({
    conclusion: { canonicalText: "It is wet.", formalization: "wet" },
    premises: [
      // No "then" and no comma → outside the Montague conditional fragment.
      { statement: { canonicalText: "If it rains it is wet.", formalization: "rain -> wet" } },
      { statement: { canonicalText: "It rains.", formalization: "rain" } },
    ],
  });
  check("montague reports incomplete on out-of-fragment NL", byId(runs, "montague").verdict.kind === "incomplete");
  check("montague names the fragment failure", byId(runs, "montague").premises[0].error === "outside the fragment");
  // The symbolic parsers are unaffected by Montague's failure.
  check("prop still valid despite montague failure", byId(runs, "propositional").verdict.kind === "valid");
}

// ---- 5. A genuine non-entailment resolves to a countermodel, not a false positive. ----
{
  const runs = runAllParsers({
    conclusion: { canonicalText: "It rains.", formalization: "rain" },
    premises: [{ statement: { canonicalText: "If it rains it is wet.", formalization: "rain -> wet" } }],
  });
  // Affirming the consequent is invalid: wet does not give rain.
  check("prop finds a countermodel for an invalid argument", byId(runs, "propositional").verdict.kind === "countermodel");
}

// ---- report ----
console.log(`\n${passed} checks passed, ${failures.length} failed.`);
if (failures.length) {
  console.log(failures.join("\n"));
  process.exit(1);
}
console.log("All argument-parser checks passed. ✓");

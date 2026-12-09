// Tests for the natural-language argument recommender's deterministic core.
//
// Self-contained; run with `npm run test:argument`. We test the pure module
// directly — the SmolLM2 call in argument.ts is a thin shell over this core, so
// no network (and no `server-only`) is touched here.
//
// Invariants: (1) the heuristic always returns a structurally sound scaffold —
// two or more non-empty, bounded, distinct premises; (2) the sentence shape
// picks the scheme (syllogism for "<X> is <Y>", modus ponens otherwise); and
// (3) sanitizePremises trims, de-duplicates, caps length, and bounds the count.

import {
  heuristicArgument,
  sanitizePremises,
  MAX_PREMISES,
  MAX_PREMISE_LEN,
} from "./argumentHeuristic";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failures.push(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
}

// ---- 1. Heuristic: a sound, non-empty scaffold for every conclusion. ----
const corpus = [
  "Socrates is mortal",
  "The ground is wet",
  "Dogs are loyal",
  "It is raining",
  "We should ban cars downtown",
];
for (const nl of corpus) {
  const arg = heuristicArgument(nl);
  check(`[${nl}] recommends something`, !!arg && arg.premises.length >= 2, JSON.stringify(arg));
  if (!arg) continue;
  check(`[${nl}] source is heuristic`, arg.source === "heuristic", arg.source);
  check(`[${nl}] names a scheme`, arg.scheme.trim().length > 0, arg.scheme);
  for (const p of arg.premises) {
    check(`[${nl}] premise non-empty`, p.text.trim().length > 0);
    check(`[${nl}] premise bounded`, p.text.length <= MAX_PREMISE_LEN);
  }
}

// ---- 2. Sentence shape selects the scheme. ----
{
  const syl = heuristicArgument("Socrates is mortal");
  check("predication -> syllogism", syl?.scheme === "syllogism", syl?.scheme);
  // The subject flows into the second premise.
  check(
    "syllogism mentions the subject",
    !!syl && syl.premises.some((p) => p.text.includes("Socrates")),
    JSON.stringify(syl)
  );
}
{
  // An expletive subject has no individual for a syllogism -> modus ponens.
  const mp = heuristicArgument("It is raining");
  check("expletive subject -> modus ponens", mp?.scheme === "modus ponens", mp?.scheme);
}
{
  const mp = heuristicArgument("We should ban cars downtown");
  check("non-predication -> modus ponens", mp?.scheme === "modus ponens", mp?.scheme);
}

// Empty input -> null, never a throw.
check("empty text -> null", heuristicArgument("   ") === null);

// ---- 3. sanitizePremises: trim, drop empties, de-dupe, cap count/length. ----
{
  const got = sanitizePremises(["  A claim.  ", "", "A claim.", "a claim.", null, "Another."]);
  check("drops empties and dupes", got.length === 2, JSON.stringify(got));
  check("trims whitespace", got[0]?.text === "A claim.", got[0]?.text);
}
{
  const many = Array.from({ length: MAX_PREMISES + 3 }, (_, i) => `Premise ${i}.`);
  check("caps premise count", sanitizePremises(many).length === MAX_PREMISES);
}
{
  const long = sanitizePremises(["x".repeat(MAX_PREMISE_LEN + 50)]);
  check("caps premise length", long[0]?.text.length === MAX_PREMISE_LEN, String(long[0]?.text.length));
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.join("\n")}`);
  console.error(`\n${passed} passed, ${failures.length} failed.`);
  process.exit(1);
}
console.log(`✓ all ${passed} argument-recommender checks passed.`);

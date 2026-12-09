// Tests for the abductive "complete a partial argument" recommender.
//
// Self-contained; run with `npm run test:abduction` (tsx, no framework).
// Central invariant, same as the blank-slate recommender: every completion
// returned must make the *combined* argument (existing premises + suggested
// missing premises) pass the real prover. Generation is heuristic; soundness is
// not. These also pin the headline gap shapes and the status transitions.

import { synthesizeMissingPremises } from "./reverseResolution";
import { verifyEntails } from "./formula";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failures.push(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
}

// ---- 1. Round-trip soundness: premises + any suggested set re-verify. ----
const cases: { premises: string[]; conclusion: string }[] = [
  { premises: ["Man(socrates)"], conclusion: "Mortal(socrates)" }, // missing rule
  { premises: ["all x (Man(x) -> Mortal(x))"], conclusion: "Mortal(socrates)" }, // missing case
  { premises: ["rain"], conclusion: "wet" }, // missing conditional
  { premises: ["rain -> wet"], conclusion: "wet" }, // missing antecedent
  { premises: ["p -> q"], conclusion: "p -> r" }, // missing chain link
  { premises: ["q -> r"], conclusion: "p -> r" }, // missing chain link (other side)
];
for (const { premises, conclusion } of cases) {
  const res = synthesizeMissingPremises(premises, conclusion);
  check(
    `[${premises.join(", ")} ⊢? ${conclusion}] is incomplete`,
    res.status === "incomplete",
    `status=${res.status}`
  );
  if (res.status !== "incomplete") continue;
  check(`[${conclusion}] yields completions`, res.sets.length > 0, `got ${res.sets.length}`);
  for (const s of res.sets) {
    const combined = [...premises, ...s.premises.map((p) => p.formula)];
    const v = verifyEntails(combined, conclusion);
    check(
      `[${conclusion}] completion "${s.schemeId}" closes the proof`,
      v.valid,
      `combined: ${combined.join("  ;  ")}`
    );
  }
}

// ---- 2. Golden: each gap shape offers its characteristic completion, hole-free. ----
const golden: {
  premises: string[];
  conclusion: string;
  scheme: string;
  formula: string;
}[] = [
  {
    premises: ["Man(socrates)"],
    conclusion: "Mortal(socrates)",
    scheme: "missing_rule",
    formula: "all x (Man(x) -> Mortal(x))",
  },
  {
    premises: ["all x (Man(x) -> Mortal(x))"],
    conclusion: "Mortal(socrates)",
    scheme: "missing_case",
    formula: "Man(socrates)",
  },
  { premises: ["rain -> wet"], conclusion: "wet", scheme: "missing_case", formula: "rain" },
  { premises: ["p -> q"], conclusion: "p -> r", scheme: "chain_link", formula: "q -> r" },
];
for (const g of golden) {
  const res = synthesizeMissingPremises(g.premises, g.conclusion);
  const found =
    res.status === "incomplete" &&
    res.sets.some(
      (s) => s.schemeId === g.scheme && s.premises.some((p) => p.formula === g.formula)
    );
  check(
    `[${g.premises.join(", ")} ⊢? ${g.conclusion}] offers ${g.scheme} "${g.formula}"`,
    found,
    res.status === "incomplete"
      ? `got [${res.sets.map((s) => `${s.schemeId}:${s.premises.map((p) => p.formula).join("&")}`).join(" | ")}]`
      : `status=${res.status}`
  );
}

// The headline gap-filler should be fully determined (no placeholders to name).
{
  const res = synthesizeMissingPremises(["Man(socrates)"], "Mortal(socrates)");
  const rule =
    res.status === "incomplete" && res.sets.find((s) => s.schemeId === "missing_rule");
  check(`missing-rule completion is hole-free`, Boolean(rule && rule.premises.every((p) => p.holes.length === 0)));
  check(`missing-rule completion builds on existing premises`, Boolean(rule && rule.origin === "completes"));
}

// ---- 3. Already-resolvable → status "valid", no completions. ----
{
  const res = synthesizeMissingPremises(
    ["Man(socrates)", "all x (Man(x) -> Mortal(x))"],
    "Mortal(socrates)"
  );
  check(`already-valid argument reports status "valid"`, res.status === "valid", `status=${res.status}`);
  check(`valid result carries a proof DAG`, res.status === "valid" && res.proofNodes.length > 0);
}

// ---- 4. No usable premises → degrades to the blank-slate recommender. ----
{
  const res = synthesizeMissingPremises([], "Mortal(socrates)");
  check(`empty premises still yields suggestions`, res.status === "incomplete" && res.sets.length > 0);
  // Unparseable premises are ignored, so they behave like the blank slate too.
  const res2 = synthesizeMissingPremises(["((("], "wet");
  check(`unparseable premises are ignored`, res2.status === "incomplete" && res2.sets.length > 0);
}

// ---- 5. Guards: never propose the conclusion, nor a premise already present. ----
{
  const res = synthesizeMissingPremises(["rain -> wet"], "wet");
  if (res.status === "incomplete") {
    const proposesConclusion = res.sets.some((s) => s.premises.some((p) => p.formula === "wet"));
    const proposesExisting = res.sets.some((s) =>
      s.premises.some((p) => p.formula === "rain -> wet")
    );
    check(`never proposes the conclusion verbatim`, !proposesConclusion);
    check(`never proposes an existing premise`, !proposesExisting);
  } else {
    check(`[rain -> wet ⊢? wet] is incomplete`, false, `status=${res.status}`);
  }
}

// ---- 6. Unparseable / empty conclusion → graceful status. ----
check(`unparseable conclusion → status "unparseable"`, synthesizeMissingPremises(["p"], "(((").status === "unparseable");
check(`empty conclusion → status "empty"`, synthesizeMissingPremises(["p"], "").status === "empty");

// ---- report ----
console.log(`\n${passed} checks passed, ${failures.length} failed.`);
if (failures.length) {
  console.log(failures.join("\n"));
  process.exit(1);
}
console.log("All abduction checks passed. ✓");

// Quick sanity check for the reward pipeline, no HTTP, no training.
//   npx tsx rl/reward_server/smoke.ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { computeMetrics } from "./graph";
import { score, type RewardWeights } from "./scoring";

const here = dirname(fileURLToPath(import.meta.url));
const weights = JSON.parse(readFileSync(join(here, "..", "config.json"), "utf8")).reward as RewardWeights;

const cases: { name: string; conclusion: string; premises: string[] }[] = [
  {
    name: "valid syllogism (FOL)",
    conclusion: "Mortal(socrates)",
    premises: ["all x (Man(x) -> Mortal(x))", "Man(socrates)"],
  },
  {
    name: "valid modus ponens (propositional)",
    conclusion: "wet",
    premises: ["rain -> wet", "rain"],
  },
  {
    name: "valid but with a duplicate premise (dedup should bite)",
    conclusion: "wet",
    premises: ["rain -> wet", "rain", "rain"],
  },
  {
    name: "invalid (premises don't entail)",
    conclusion: "wet",
    premises: ["rain -> wet", "cloudy"],
  },
  {
    name: "unparsable premise",
    conclusion: "wet",
    premises: ["rain ->", "rain"],
  },
  { name: "no premises", conclusion: "wet", premises: [] },
];

for (const c of cases) {
  const { reward, metrics, breakdown } = score(computeMetrics(c.premises, c.conclusion), weights);
  console.log(`\n# ${c.name}`);
  console.log(`  reward = ${reward.toFixed(3)}`);
  console.log(
    `  valid=${metrics.valid} logic=${metrics.logic} distinctPremises=${metrics.distinctPremises} resolvents=${metrics.resolventClauses} inputUsed=${metrics.inputClausesUsed}`
  );
  console.log(`  breakdown=`, breakdown);
}

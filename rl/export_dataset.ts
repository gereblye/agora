// Export formalized statements from the Agora DB into the RL conclusions dataset.
//
// Grows rl/data/conclusions.jsonl beyond the hand-written seeds by pulling every
// published, formalized statement out of the live database and writing it in the
// same shape the trainer reads ({id, conclusion_nl, conclusion_formula, level}).
// The more distinct conclusions the policy trains on, the less it overfits the
// tiny seed set during a long run.
//
// Usage:
//   npx tsx rl/export_dataset.ts                       # -> rl/data/conclusions.db.jsonl
//   npx tsx rl/export_dataset.ts --out rl/data/x.jsonl # custom output
//   npx tsx rl/export_dataset.ts --conclusions-only    # only statements some argument concludes
//   npx tsx rl/export_dataset.ts --merge-seed          # also include the seed conclusions.jsonl
//
// Only statements with a non-null formalization and level >= 1 (propositional or
// predicate) are usable as RL conclusions — level-0 natural-language statements
// have no formula for the resolution reward to prove against. Merged duplicates
// and unpublished drafts are skipped, and we dedup by formula so repeated
// phrasings of the same logical claim don't flood the set.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { prisma } from "../src/lib/db";

type Row = { id: string; conclusion_nl: string; conclusion_formula: string; level: number };

function arg(flag: string): string | boolean {
  const i = process.argv.indexOf(flag);
  if (i < 0) return false;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : true;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const conclusionsOnly = Boolean(arg("--conclusions-only"));
  const mergeSeed = Boolean(arg("--merge-seed"));
  const outArg = arg("--out");
  const out = typeof outArg === "string" ? outArg : join(here, "data", "conclusions.db.jsonl");

  const statements = await prisma.statement.findMany({
    where: {
      status: "published",
      mergedIntoId: null,
      level: { gte: 1 },
      formalization: { not: null },
      // A genuine conclusion is one at least one argument concludes.
      ...(conclusionsOnly ? { concludes: { some: {} } } : {}),
    },
    select: { id: true, canonicalText: true, formalization: true, level: true },
    orderBy: { createdAt: "asc" },
  });

  const rows: Row[] = [];
  const seenFormula = new Set<string>();

  const push = (r: Row) => {
    const key = r.conclusion_formula.replace(/\s+/g, " ").trim();
    if (!key || seenFormula.has(key)) return;
    seenFormula.add(key);
    rows.push(r);
  };

  if (mergeSeed) {
    const seedPath = join(here, "data", "conclusions.jsonl");
    try {
      for (const line of readFileSync(seedPath, "utf8").split("\n")) {
        const t = line.trim();
        if (t) push(JSON.parse(t) as Row);
      }
    } catch {
      // No seed file — nothing to merge.
    }
  }

  for (const s of statements) {
    push({
      id: s.id,
      conclusion_nl: s.canonicalText,
      conclusion_formula: (s.formalization ?? "").trim(),
      level: s.level,
    });
  }

  const jsonl = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
  writeFileSync(out, jsonl);

  const byLevel = rows.reduce<Record<number, number>>((m, r) => ((m[r.level] = (m[r.level] ?? 0) + 1), m), {});
  console.log(`[export] wrote ${rows.length} conclusions -> ${out}`);
  console.log(`[export] by level:`, byLevel, conclusionsOnly ? "(conclusions only)" : "(all formalized)");
  if (out.endsWith("conclusions.db.jsonl")) {
    console.log(`[export] point training at it: set dataset.path in rl/config.json to "rl/data/conclusions.db.jsonl"`);
    console.log(`[export] (or re-run with --out rl/data/conclusions.jsonl --merge-seed to replace the seed set in place)`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

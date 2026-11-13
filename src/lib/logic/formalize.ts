import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { parseFol, parseFormula, isFirstOrder, detectLevel } from "./formula";
import { heuristicFormalize } from "./formalizeHeuristic";
import { montagueFormalize } from "./montague";

// Re-exported so the heuristic stays reachable through the formalizer's module,
// its historical home, even though the pure implementation now lives next door.
export { heuristicFormalize };

// Natural-language → formula authoring assistance (docs/PLAN.md §9).
//
// Given a conclusion written in plain English, propose a *candidate* logical
// formula in the grammar the resolution engines parse (operators ~ & | -> <->,
// quantifiers `all x` / `exists x` — the parser also accepts the glyphs ∀/∃ and
// ¬ ∧ ∨ → ↔ — predicates `Mortal(x)`, constants like `socrates`). We emit the
// canonical ASCII/keyword form for storage consistency. The candidate is
// enrichment, never authoritative: it is always
// validated by the real parser here and re-confirmed (and editable) by the
// author in the builder before it drives anything.
//
// Two sources, in order: Claude when ANTHROPIC_API_KEY is set, else a small
// deterministic pattern parser so the aid still does something offline / in a
// dev environment without a key. Whichever produced it, an unparseable result
// is discarded — we never hand the builder a formula the engine would reject.

export type FormalizationSuggestion = {
  formula: string;
  level: 1 | 2; // 1 = propositional, 2 = predicate
  source: "llm" | "montague" | "heuristic";
};

// A candidate only counts if it parses in the engine that would run it.
function parses(formula: string): boolean {
  const f = formula.trim();
  if (!f) return false;
  try {
    if (isFirstOrder(f)) parseFol(f);
    else parseFormula(f);
    return true;
  } catch {
    return false;
  }
}

export async function suggestFormalization(
  text: string
): Promise<FormalizationSuggestion | null> {
  const nl = text.trim();
  if (!nl) return null;

  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const formula = await llmFormalize(nl);
      if (formula && parses(formula)) {
        return { formula, level: detectLevel(formula), source: "llm" };
      }
    } catch {
      // Network/quota/parse failure — fall through to the offline parsers.
    }
  }

  // Offline, structured first pass: the compositional Montague-style parser. It
  // reaches constructions the whole-sentence patterns can't (notably nested
  // quantifiers), so prefer it; its output is already validated below.
  const m = montagueFormalize(nl);
  if (m && parses(m.formula)) {
    return { formula: m.formula, level: m.level, source: "montague" };
  }

  // Last resort: the pattern formalizer.
  const h = heuristicFormalize(nl);
  if (h && parses(h)) {
    return { formula: h, level: detectLevel(h), source: "heuristic" };
  }
  return null;
}

// ---------- Claude path ----------

const MODEL = process.env.FORMALIZE_MODEL || "claude-haiku-5-5";

const SYSTEM = `You convert ONE natural-language claim into a single formula of first-order (or propositional) logic for an argument-mapping tool.

Respond with ONLY the formula — no prose, no backticks, no explanation.

Grammar:
- Connectives: ~ (not), & (and), | (or), -> (implies), <-> (iff).
- Quantifiers: "all x (...)" and "exists x (...)". Variables are single lowercase letters (x, y, z).
- Predicates are CamelCase applied to terms: Mortal(x), Loves(john, mary). A bare propositional atom (0-ary predicate) is just a CamelCase name: Raining.
- Individual constants (proper names / specific things) are lowercase identifiers; join multiple words with underscores: socrates, the_ground.

Conventions:
- A claim about a specific named individual uses a constant: "Socrates is mortal" -> Mortal(socrates); "Socrates is a man" -> Man(socrates).
- A universal claim uses all ... ->: "All men are mortal" -> all x (Man(x) -> Mortal(x)).
- An existential claim uses exists ... &: "Some politicians are honest" -> exists x (Politician(x) & Honest(x)).
- A negative universal: "No cats are dogs" -> all x (Cat(x) -> ~Dog(x)).
- A conditional between whole clauses with no shared individual uses propositional atoms: "If it rains, the ground is wet" -> Raining -> GroundWet.
- Prefer predicates + quantifiers when the sentence is about a kind or relates individuals; use plain atoms only for whole-clause combinations.
- Keep predicate and constant names short and canonical; reuse the same name for the same concept.

Examples:
Socrates is mortal -> Mortal(socrates)
All humans are mortal -> all x (Human(x) -> Mortal(x))
If Socrates is a man then Socrates is mortal -> Man(socrates) -> Mortal(socrates)
Some men are honest -> exists x (Man(x) & Honest(x))
No cats are dogs -> all x (Cat(x) -> ~Dog(x))
It is raining and it is cold -> Raining & Cold
The ground is not wet -> ~Wet(the_ground)`;

async function llmFormalize(nl: string): Promise<string | null> {
  const client = new Anthropic({ maxRetries: 1 });
  const msg = await client.messages.create(
    {
      model: MODEL,
      max_tokens: 200,
      system: SYSTEM,
      messages: [{ role: "user", content: nl }],
    },
    { timeout: 12_000 }
  );
  const raw = msg.content
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("")
    .trim();
  return cleanFormula(raw);
}

// Pull a single formula line out of the model's reply, tolerating stray fences
// or a leading "->" echo even though the prompt asks for none.
function cleanFormula(raw: string): string | null {
  const body = raw
    .replace(/```[a-zA-Z]*/g, "")
    .replace(/```/g, "")
    .trim();
  if (!body) return null;
  const lines = body
    .split("\n")
    .map((l) => l.replace(/^\s*->\s*/, "").trim())
    .filter(Boolean);
  if (!lines.length) return null;
  // Prefer a line that looks like a formula; else the first non-empty line.
  const looksLogical = (l: string) => /~|&|\||->|<->|\b(all|exists)\b|[A-Za-z_]\w*\(/.test(l);
  return lines.find(looksLogical) ?? lines[0];
}

// Conventional logic notation → the ASCII mini-syntax the resolution parsers
// tokenize (docs/PLAN.md §9).
//
// The two provers (resolution.ts, resolutionFol.ts) share one tiny grammar:
// connectives ~ & | -> <-> and quantifiers `all x` / `exists x`. Authors, though,
// reach for the glyphs they'd write on paper — ∀ / ∃ for the quantifiers, ¬ ∧ ∨
// → ↔ for the connectives. This module folds that conventional first-order
// notation down to the keyword/ASCII form before either parser tokenizes, so the
// grammar and every prover downstream stay unchanged while the input surface
// accepts real FOL. It also centralizes the propositional-vs-first-order
// detector the parsers' callers dispatch on.

// Each glyph (or word alias) → the ASCII token it stands for. Spaces around the
// replacement keep glued input like "∀x" or "A∧B" tokenizing cleanly.
const REPLACEMENTS: [RegExp, string][] = [
  // Quantifiers: ∀ / ∃, plus the common `forall` spelling of `all`.
  [/∀/g, " all "], // ∀
  [/∃/g, " exists "], // ∃
  [/\bforall\b/gi, " all "],
  // Connectives, so a quantified formula can use the matching glyphs throughout.
  [/¬/g, " ~ "], // ¬
  [/∧/g, " & "], // ∧
  [/∨/g, " | "], // ∨
  [/[↔⇔≡]/g, " <-> "], // ↔ ⇔ ≡  (bi-implication) — before single arrows
  [/[→⇒⊃]/g, " -> "], // → ⇒ ⊃  (implication)
];

// Rewrite conventional glyphs to the ASCII mini-syntax. Pure ASCII input is left
// untouched (the patterns only match the glyphs / the `forall` alias), so this is
// a safe no-op for the formulas the heuristic and LLM already emit.
export function normalizeNotation(src: string): string {
  let out = src;
  for (const [re, rep] of REPLACEMENTS) out = out.replace(re, rep);
  return out;
}

// A formula is first-order if it uses a quantifier (keyword or glyph) or predicate
// application (an identifier immediately followed by "(" — propositional grouping
// never is). Checked against the raw source, so it recognizes the glyph forms too.
export function isFirstOrder(src: string): boolean {
  return (
    /\b(all|exists|forall)\b/.test(src) ||
    /[∀∃]/.test(src) ||
    /[A-Za-z_]\w*\(/.test(src)
  );
}

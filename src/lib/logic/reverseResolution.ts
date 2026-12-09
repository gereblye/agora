// Reverse-resolution premise recommender (docs/PLAN.md — argument builder).
//
// Forward, the prover shows `P₁…Pₙ ⊨ C` by negating C, converting to CNF, and
// resolving to the empty clause □. This module runs that backwards: starting
// from a conclusion's formula, it synthesizes parent clauses whose *forward*
// resolution reproduces the conclusion, and surfaces each as a candidate
// premise. The canonical case is the FOL syllogism — a conclusion literal
// `Mortal(socrates)` divides into a unit literal `Man(socrates)` and a
// universal clause `all x (Man(x) -> Mortal(x))`, introducing one fresh
// predicate (`Man`) the author then names.
//
// Generation is heuristic and infinitely branching, so it is bounded to a small
// library of named inference-scheme templates plus the generic literal split.
// Correctness is not heuristic: every synthesized set is run back through the
// real prover (`verifyEntails`) and only confirmed-valid sets are returned.

import {
  parseFol,
  verifyEntails,
  type FolFormula,
  type FolTerm,
  type ProofNode,
} from "./formula";

// A placeholder symbol in a synthesized premise that the author must replace
// with a real claim. `id` is the exact identifier used in the formula string,
// so the accept-flow can find-and-replace it (word-boundary) across the set.
export type Hole = {
  id: string;
  role: "atom" | "pred";
  placeholder: string;
};

export type PremiseRec = {
  formula: string; // formalization, e.g. "all x (P(x) -> Mortal(x))"
  nlTemplate: string; // readable scaffold with {hole} blanks, e.g. "All {P} are mortal."
  holes: Hole[];
};

export type RecommendationSet = {
  schemeId: string; // "syllogism" | "modus_ponens" | "hypothetical_syllogism" | ...
  label: string;
  premises: PremiseRec[];
  proofNodes: ProofNode[]; // the verified refutation DAG (for a proof preview)
  score: number;
  // Set by the abductive recommender: "completes" builds on the author's
  // existing premises, "fresh" is a standalone sub-argument. Absent in the
  // blank-slate `synthesizePremiseSets` output.
  origin?: "completes" | "fresh";
};

// A candidate before verification/scoring.
type Raw = {
  schemeId: string;
  label: string;
  base: number; // base score for the scheme (quality/legibility)
  premises: PremiseRec[];
};

// ---------- name hygiene ----------

function collectTermNames(t: FolTerm, out: Set<string>) {
  if (t.kind === "var") out.add(t.name);
  else {
    out.add(t.name);
    t.args.forEach((a) => collectTermNames(a, out));
  }
}
function collectNames(f: FolFormula, out: Set<string>) {
  switch (f.t) {
    case "pred":
      out.add(f.pred);
      f.args.forEach((t) => collectTermNames(t, out));
      return;
    case "not":
      collectNames(f.f, out);
      return;
    case "and":
    case "or":
    case "imp":
    case "iff":
      collectNames(f.l, out);
      collectNames(f.r, out);
      return;
    case "all":
    case "exists":
      out.add(f.v);
      collectNames(f.f, out);
      return;
  }
}

const ATOM_POOL = ["A", "B", "C", "D", "E", "F", "G", "H"];
const PRED_POOL = ["P", "Q", "R", "S", "T", "U"];
const VAR_POOL = ["x", "y", "z", "w", "u", "v"];

// A fresh-name picker over a pool that never collides with names already in use
// (the conclusion's own symbols, and anything handed out earlier in this call).
function makeFresh(used: Set<string>) {
  return (pool: string[]): string => {
    for (const base of pool) {
      if (!used.has(base)) {
        used.add(base);
        return base;
      }
    }
    for (let i = 1; ; i++) {
      for (const base of pool) {
        const n = `${base}${i}`;
        if (!used.has(n)) {
          used.add(n);
          return n;
        }
      }
    }
  };
}

// ---------- rendering ----------

function termStr(t: FolTerm): string {
  if (t.kind === "var") return t.name;
  return t.args.length ? `${t.name}(${t.args.map(termStr).join(", ")})` : t.name;
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// Precedence for parenthesizing when re-rendering conclusion subformulas.
const PREC = { iff: 1, imp: 2, or: 3, and: 4, not: 5, atom: 6 } as const;

function wrap(s: string, prec: number, parent: number): string {
  return prec < parent ? `(${s})` : s;
}

// Render a formula AST back to the engines' concrete syntax. Quantifier bodies
// are always parenthesized because `all x` binds only the following unary in the
// grammar (so `all x (P(x) -> Q(x))` must keep its parens).
function fstr(f: FolFormula, parent = 0): string {
  switch (f.t) {
    case "pred":
      return f.args.length ? `${f.pred}(${f.args.map(termStr).join(", ")})` : f.pred;
    case "not":
      return `~${fstr(f.f, PREC.not)}`;
    case "and":
      return wrap(`${fstr(f.l, PREC.and)} & ${fstr(f.r, PREC.and)}`, PREC.and, parent);
    case "or":
      return wrap(`${fstr(f.l, PREC.or)} | ${fstr(f.r, PREC.or)}`, PREC.or, parent);
    case "imp":
      return wrap(`${fstr(f.l, PREC.imp + 1)} -> ${fstr(f.r, PREC.imp)}`, PREC.imp, parent);
    case "iff":
      return wrap(`${fstr(f.l, PREC.iff + 1)} <-> ${fstr(f.r, PREC.iff)}`, PREC.iff, parent);
    case "all":
      return `all ${f.v} (${fstr(f.f, 0)})`;
    case "exists":
      return `exists ${f.v} (${fstr(f.f, 0)})`;
  }
}

// ---------- templates (reverse-resolution rules) ----------
//
// Each template takes the conclusion AST, its rendered form `C`, a readable
// conclusion phrase, and a fresh-name picker, and returns zero or more raw
// candidate sets whose forward resolvent is the conclusion.

type Ctx = {
  ast: FolFormula;
  C: string; // normalized conclusion formula
  phrase: string; // natural-language conclusion (falls back to C)
  fresh: (pool: string[]) => string;
};

// Parenthesize a rendered subformula before splicing it into a larger one, so
// operator precedence can't re-bracket it (e.g. `A | (p -> r)`, not `A | p -> r`
// which would parse as `(A | p) -> r`). A bare literal/negation never needs it;
// over-parenthesizing a compound is always safe and parses identically.
function paren(f: FolFormula, s: string): string {
  return f.t === "and" || f.t === "or" || f.t === "imp" || f.t === "iff" ? `(${s})` : s;
}

// Modus ponens: `A`, `A -> C ⊢ C`. Valid for ANY conclusion — the universal
// fallback that guarantees at least one recommendation.
function tplModusPonens({ ast, C, phrase, fresh }: Ctx): Raw[] {
  const a = fresh(ATOM_POOL);
  const hole: Hole = { id: a, role: "atom", placeholder: a };
  return [
    {
      schemeId: "modus_ponens",
      label: "Modus ponens",
      base: 0.7,
      premises: [
        { formula: a, nlTemplate: `{${a}}`, holes: [hole] },
        {
          formula: `${a} -> ${paren(ast, C)}`,
          nlTemplate: `If {${a}}, then ${phrase}.`,
          holes: [hole],
        },
      ],
    },
  ];
}

// Disjunctive syllogism: `A | C`, `~A ⊢ C`. Also universally applicable.
function tplDisjunctiveSyllogism({ ast, C, phrase, fresh }: Ctx): Raw[] {
  const a = fresh(ATOM_POOL);
  const hole: Hole = { id: a, role: "atom", placeholder: a };
  return [
    {
      schemeId: "disjunctive_syllogism",
      label: "Disjunctive syllogism",
      base: 0.6,
      premises: [
        {
          formula: `${a} | ${paren(ast, C)}`,
          nlTemplate: `Either {${a}}, or ${phrase}.`,
          holes: [hole],
        },
        { formula: `~${a}`, nlTemplate: `It is not the case that {${a}}.`, holes: [hole] },
      ],
    },
  ];
}

// Hypothetical syllogism: conclusion `X -> Z` ⟵ `X -> Y`, `Y -> Z`.
function tplHypotheticalSyllogism({ ast, fresh }: Ctx): Raw[] {
  if (ast.t !== "imp") return [];
  const x = paren(ast.l, fstr(ast.l));
  const z = paren(ast.r, fstr(ast.r));
  const y = fresh(ATOM_POOL);
  const hole: Hole = { id: y, role: "atom", placeholder: y };
  return [
    {
      schemeId: "hypothetical_syllogism",
      label: "Hypothetical syllogism (chaining)",
      base: 0.95,
      premises: [
        { formula: `${x} -> ${y}`, nlTemplate: `If ${x}, then {${y}}.`, holes: [hole] },
        { formula: `${y} -> ${z}`, nlTemplate: `If {${y}}, then ${z}.`, holes: [hole] },
      ],
    },
  ];
}

// Conjunction introduction: conclusion `A & B` ⟵ premises `A`, `B` (no holes).
function tplConjunction({ ast }: Ctx): Raw[] {
  if (ast.t !== "and") return [];
  const left = fstr(ast.l);
  const right = fstr(ast.r);
  return [
    {
      schemeId: "conjunction_intro",
      label: "Conjunction",
      base: 0.95,
      premises: [
        { formula: left, nlTemplate: left, holes: [] },
        { formula: right, nlTemplate: right, holes: [] },
      ],
    },
  ];
}

// Modus tollens: conclusion `~A` ⟵ `A -> B`, `~B`.
function tplModusTollens({ ast, fresh }: Ctx): Raw[] {
  if (ast.t !== "not") return [];
  const a = paren(ast.f, fstr(ast.f));
  const b = fresh(ATOM_POOL);
  const hole: Hole = { id: b, role: "atom", placeholder: b };
  return [
    {
      schemeId: "modus_tollens",
      label: "Modus tollens",
      base: 0.9,
      premises: [
        { formula: `${a} -> ${b}`, nlTemplate: `If ${a}, then {${b}}.`, holes: [hole] },
        { formula: `~${b}`, nlTemplate: `It is not the case that {${b}}.`, holes: [hole] },
      ],
    },
  ];
}

// Syllogism / universal instantiation (the headline case): a ground literal
// `Q(t₁…tₙ)` divides into the unit `P(t₁…tₙ)` and the universal rule
// `all v₁…vₙ (P(v₁…vₙ) -> Q(v₁…vₙ))`, introducing one fresh predicate P.
function tplSyllogism({ ast, fresh }: Ctx): Raw[] {
  if (ast.t !== "pred" || ast.args.length === 0) return [];
  const q = ast.pred;
  const argStr = ast.args.map(termStr).join(", ");
  const n = ast.args.length;
  const p = fresh(PRED_POOL);
  const vars = Array.from({ length: n }, () => fresh(VAR_POOL));
  const varArgs = vars.join(", ");
  const prefix = vars.map((v) => `all ${v} `).join("");
  const hole: Hole = { id: p, role: "pred", placeholder: p };

  const subject = n === 1 ? termStr(ast.args[0]) : `(${argStr})`;
  const unitNl = n === 1 ? `${cap(subject)} is a {${p}}.` : `{${p}} holds of ${subject}.`;
  const ruleNl =
    n === 1 ? `Every {${p}} is ${q.toLowerCase()}.` : `Whenever {${p}} holds, so does ${q}.`;

  return [
    {
      schemeId: "syllogism",
      label: "Syllogism (universal instantiation)",
      base: 1.0,
      premises: [
        { formula: `${p}(${argStr})`, nlTemplate: unitNl, holes: [hole] },
        {
          formula: `${prefix}(${p}(${varArgs}) -> ${q}(${varArgs}))`,
          nlTemplate: ruleNl,
          holes: [hole],
        },
      ],
    },
  ];
}

const TEMPLATES = [
  tplSyllogism,
  tplHypotheticalSyllogism,
  tplConjunction,
  tplModusTollens,
  tplModusPonens,
  tplDisjunctiveSyllogism,
];

// ---------- dedupe ----------

// A structural key that ignores the particular fresh names chosen, so two
// templates that synthesize the same set collapse. Hole ids are replaced by
// positional markers (#0, #1 …) in first-appearance order.
function normKey(set: Raw): string {
  const order: string[] = [];
  for (const p of set.premises)
    for (const h of p.holes) if (!order.includes(h.id)) order.push(h.id);
  const sub = (s: string) => {
    let out = s;
    order.forEach((id, i) => {
      out = out.replace(new RegExp(`\\b${id}\\b`, "g"), `#${i}`);
    });
    return out;
  };
  return set.premises
    .map((p) => sub(p.formula))
    .sort()
    .join(" || ");
}

// ---------- entry point ----------

export type SynthesizeOptions = { maxSets?: number };

// Synthesize verified premise sets that deductively entail `conclusionFormula`.
// Returns [] for an unparseable conclusion. `conclusionText` (the natural-
// language claim) is woven into the readable premise scaffolds when given.
export function synthesizePremiseSets(
  conclusionFormula: string,
  conclusionText?: string,
  opts: SynthesizeOptions = {}
): RecommendationSet[] {
  const maxSets = opts.maxSets ?? 6;

  let ast: FolFormula;
  try {
    ast = parseFol(conclusionFormula);
  } catch {
    return [];
  }

  const used = new Set<string>();
  collectNames(ast, used);
  const C = fstr(ast);
  const phrase = conclusionText?.trim() || C;

  // Run every template. Each gets its own fresh picker sharing the conclusion's
  // reserved names, so names stay distinct within a set but may repeat across
  // independent sets (which is fine — they are separate recommendations).
  const raws: Raw[] = [];
  for (const tpl of TEMPLATES) {
    const fresh = makeFresh(new Set(used));
    raws.push(...tpl({ ast, C, phrase, fresh }));
  }

  // Verify, score, dedupe, rank.
  const seen = new Map<string, RecommendationSet>();
  for (const raw of raws) {
    const formulas = raw.premises.map((p) => p.formula);

    // Begging-the-question guard: never recommend the conclusion as a premise.
    if (formulas.some((f) => f === C)) continue;

    const check = verifyEntails(formulas, conclusionFormula);
    if (!check.valid) continue;

    const holeCount = new Set(raw.premises.flatMap((p) => p.holes.map((h) => h.id))).size;
    const score = raw.base - 0.05 * holeCount - 0.02 * Math.max(0, raw.premises.length - 2);

    const rec: RecommendationSet = {
      schemeId: raw.schemeId,
      label: raw.label,
      premises: raw.premises,
      proofNodes: check.nodes,
      score,
    };

    const key = normKey(raw);
    const prev = seen.get(key);
    if (!prev || rec.score > prev.score) seen.set(key, rec);
  }

  return [...seen.values()].sort((a, b) => b.score - a.score).slice(0, maxSets);
}

// =====================================================================
// Abduction: complete a partial, not-yet-resolvable argument
// =====================================================================
//
// `synthesizePremiseSets` answers "give me premises for this conclusion" from a
// blank slate. This section answers the follow-on question the builder actually
// hits most: the author has *some* premises and a conclusion, but the prover
// can't close the gap — `P₁…Pₖ ⊭ C`. What single clause (or few) is missing so
// that `P₁…Pₖ, M ⊨ C`?
//
// This is abduction, and it is unbounded in general, so we keep the module's
// discipline: generate candidate missing clauses from a small set of structural
// templates that read the *existing* premises against the conclusion, then let
// the real prover have the final word — every surfaced completion is checked
// with `verifyEntails([...premises, ...missing], C)` and only confirmed ones are
// returned. The payoff over the blank-slate case is concreteness: because the
// surrounding argument pins the vocabulary down, the best completions carry no
// placeholders at all (you have `Man(socrates)` and want `Mortal(socrates)` →
// the missing rule `all x (Man(x) -> Mortal(x))` is fully determined).

// Whether a recommended set builds on the author's existing premises (a true
// gap-filler) or stands alone (a fresh sub-argument offered as a fallback).
export type SetOrigin = "completes" | "fresh";

export type MissingPremiseResult =
  | { status: "empty" } // nothing to work with (no conclusion formula)
  | { status: "unparseable" } // the conclusion formula doesn't parse
  | { status: "valid"; proofNodes: ProofNode[] } // already resolvable — nothing missing
  | { status: "incomplete"; sets: RecommendationSet[] }; // completions to choose from

// Render a premise/conclusion to the engines' concrete syntax, or null if it
// doesn't parse (unformalized or malformed premises are simply ignored as
// logical context — they can't participate in a proof).
function parseOrNull(src: string): FolFormula | null {
  try {
    return parseFol(src);
  } catch {
    return null;
  }
}

// ---------- AST substitution (for instantiating universal rules) ----------

function substTerm(t: FolTerm, map: Map<string, FolTerm>): FolTerm {
  if (t.kind === "var") return map.get(t.name) ?? t;
  return { kind: "fun", name: t.name, args: t.args.map((a) => substTerm(a, map)) };
}
function substVars(f: FolFormula, map: Map<string, FolTerm>): FolFormula {
  switch (f.t) {
    case "pred":
      return { t: "pred", pred: f.pred, args: f.args.map((a) => substTerm(a, map)) };
    case "not":
      return { t: "not", f: substVars(f.f, map) };
    case "and":
    case "or":
    case "imp":
    case "iff":
      return { t: f.t, l: substVars(f.l, map), r: substVars(f.r, map) } as FolFormula;
    case "all":
    case "exists":
      return { t: f.t, v: f.v, f: substVars(f.f, map) };
  }
}

// Free variables of a formula (those not bound by an enclosing quantifier).
function freeVars(f: FolFormula, bound: Set<string>, out: Set<string>) {
  switch (f.t) {
    case "pred": {
      const walk = (t: FolTerm) => {
        if (t.kind === "var") {
          if (!bound.has(t.name)) out.add(t.name);
        } else t.args.forEach(walk);
      };
      f.args.forEach(walk);
      return;
    }
    case "not":
      return freeVars(f.f, bound, out);
    case "all":
    case "exists": {
      const next = new Set(bound);
      next.add(f.v);
      return freeVars(f.f, next, out);
    }
    default:
      freeVars(f.l, bound, out);
      freeVars(f.r, bound, out);
  }
}

// Strip leading universal quantifiers, returning the bound vars and the body.
function stripUniversals(f: FolFormula): { vars: string[]; body: FolFormula } {
  const vars: string[] = [];
  let body = f;
  while (body.t === "all") {
    vars.push(body.v);
    body = body.f;
  }
  return { vars, body };
}

// One-way match of a universal rule's consequent against a target predicate:
// bind each quantified var to the target's corresponding argument, requiring any
// non-variable position to already agree. Returns the binding, or null on a
// clash. This is the restricted unification the clean syllogism needs — enough
// to instantiate `all x (P(x) -> Q(x))` at `Q(socrates)` without pulling in the
// full prover's unifier.
function matchConsequent(
  cons: FolFormula,
  target: FolFormula,
  vars: Set<string>
): Map<string, FolTerm> | null {
  if (cons.t !== "pred" || target.t !== "pred") return null;
  if (cons.pred !== target.pred || cons.args.length !== target.args.length) return null;
  const map = new Map<string, FolTerm>();
  for (let i = 0; i < cons.args.length; i++) {
    const c = cons.args[i];
    const u = target.args[i];
    if (c.kind === "var" && vars.has(c.name)) {
      const prev = map.get(c.name);
      if (prev && termStr(prev) !== termStr(u)) return null; // inconsistent binding
      map.set(c.name, u);
    } else if (termStr(c) !== termStr(u)) {
      return null; // fixed position must already agree
    }
  }
  return map;
}

// ---------- abductive templates ----------
//
// Each reads the parsed premises against the conclusion and proposes zero or more
// *missing* premise sets. Candidates are raw; verification happens centrally.

type AbCtx = {
  premises: FolFormula[];
  concl: FolFormula;
  C: string; // rendered conclusion
  phrase: string; // natural-language conclusion
  fresh: (pool: string[]) => string;
};

// Supply the missing *rule*: the author has a case `P(t)` and wants `Q(t)`.
// FOL → the universal `all x (P(x) -> Q(x))`; propositional → `p -> C`. Both are
// hole-free (every symbol is already on the table), which is the whole appeal.
function abMissingRule({ premises, concl, C, phrase }: AbCtx): Raw[] {
  if (concl.t !== "pred") return [];
  const out: Raw[] = [];
  for (const p of premises) {
    if (p.t !== "pred") continue;
    if (p.pred === concl.pred) continue; // same predicate ⇒ nothing to bridge
    // Propositional (both 0-ary): a plain conditional.
    if (p.args.length === 0 && concl.args.length === 0) {
      const a = p.pred;
      out.push({
        schemeId: "missing_rule",
        label: "Missing rule (conditional)",
        base: 0.9,
        premises: [
          { formula: `${a} -> ${paren(concl, C)}`, nlTemplate: `If ${a}, then ${phrase}.`, holes: [] },
        ],
      });
      continue;
    }
    // First-order: a universal generalization, but only when the case and the
    // goal are about the *same* individuals (same argument tuple) — otherwise
    // which generalization is meant is ambiguous and we don't guess.
    if (
      p.args.length === concl.args.length &&
      p.args.length > 0 &&
      p.args.every((a, i) => termStr(a) === termStr(concl.args[i]))
    ) {
      const n = p.args.length;
      // Reuse the conclusion's own variable-free argument names are constants;
      // pick fresh variables for the quantified rule.
      const vars = Array.from({ length: n }, (_, k) => VAR_POOL[k] ?? `x${k}`);
      const varArgs = vars.join(", ");
      const prefix = vars.map((v) => `all ${v} `).join("");
      const ruleNl =
        n === 1
          ? `Every ${p.pred} is ${concl.pred}.`
          : `Whenever ${p.pred} holds, so does ${concl.pred}.`;
      out.push({
        schemeId: "missing_rule",
        label: "Missing rule (universal)",
        base: 1.0,
        premises: [
          {
            formula: `${prefix}(${p.pred}(${varArgs}) -> ${concl.pred}(${varArgs}))`,
            nlTemplate: ruleNl,
            holes: [],
          },
        ],
      });
    }
  }
  return out;
}

// Supply the missing *case*: the author has a rule `all x (P(x) -> Q(x))` (or a
// conditional `A -> B`) whose consequent matches the goal, and needs its
// antecedent. Hole-free — the rule fixes exactly what's required.
function abMissingCase({ premises, concl, C }: AbCtx): Raw[] {
  const out: Raw[] = [];
  for (const p of premises) {
    const { vars, body } = stripUniversals(p);
    if (body.t !== "imp") continue;
    const V = new Set(vars);
    const map = matchConsequent(body.r, concl, V);
    if (!map) continue;
    const ante = substVars(body.l, map);
    // Refuse if the instantiated antecedent still has free variables (the rule
    // under-determines the case) or if it just restates the conclusion.
    const fv = new Set<string>();
    freeVars(ante, new Set(), fv);
    if ([...fv].some((v) => V.has(v))) continue;
    const aStr = fstr(ante);
    if (aStr === C) continue;
    out.push({
      schemeId: "missing_case",
      label: vars.length ? "Missing case (instantiate your rule)" : "Missing antecedent",
      base: 0.95,
      premises: [{ formula: aStr, nlTemplate: glossAtom(ante, aStr), holes: [] }],
    });
  }
  return out;
}

// Supply the missing *link* in a chain: the goal is `X -> Z` and the author has
// `X -> Y` (need `Y -> Z`) or `W -> Z` (need `X -> W`). Hypothetical-syllogism
// gap-filling, hole-free.
function abChainLink({ premises, concl }: AbCtx): Raw[] {
  if (concl.t !== "imp") return [];
  const X = concl.l;
  const Z = concl.r;
  const xs = fstr(X);
  const zs = fstr(Z);
  const out: Raw[] = [];
  for (const p of premises) {
    if (p.t !== "imp") continue;
    const as = fstr(p.l);
    const bs = fstr(p.r);
    if (as === xs && bs !== zs) {
      // have X -> Y, need Y -> Z
      out.push({
        schemeId: "chain_link",
        label: "Missing link (chain to conclusion)",
        base: 0.95,
        premises: [
          {
            formula: `${paren(p.r, bs)} -> ${paren(Z, zs)}`,
            nlTemplate: `If ${bs}, then ${zs}.`,
            holes: [],
          },
        ],
      });
    } else if (bs === zs && as !== xs) {
      // have W -> Z, need X -> W
      out.push({
        schemeId: "chain_link",
        label: "Missing link (chain from premise)",
        base: 0.9,
        premises: [
          {
            formula: `${paren(X, xs)} -> ${paren(p.l, as)}`,
            nlTemplate: `If ${xs}, then ${as}.`,
            holes: [],
          },
        ],
      });
    }
  }
  return out;
}

// A light English gloss for a hole-free atom/literal; falls back to the formula.
function glossAtom(f: FolFormula, rendered: string): string {
  if (f.t === "pred" && f.args.length === 1) {
    return `${cap(termStr(f.args[0]))} is a ${f.pred}.`;
  }
  if (f.t === "not") return `It is not the case that ${fstr(f.f)}.`;
  return rendered;
}

const AB_TEMPLATES = [abMissingRule, abMissingCase, abChainLink];

// ---------- entry point ----------

export type MissingOptions = { maxSets?: number };

// Given the author's (formalized) premises and a conclusion, decide whether the
// argument already resolves and, if not, synthesize verified sets of *missing*
// premises that would complete it.
//
//  - No conclusion formula            → { status: "empty" }
//  - Conclusion won't parse           → { status: "unparseable" }
//  - Premises already entail it       → { status: "valid", proofNodes }
//  - Otherwise                        → { status: "incomplete", sets }
//
// When there are no usable (parseable) premises, this degrades gracefully to the
// blank-slate recommender, so a single call powers the builder's whole arc:
// "here's how to start" → "here's what's missing" → "it's valid ✓".
export function synthesizeMissingPremises(
  premiseFormulas: string[],
  conclusionFormula: string,
  conclusionText?: string,
  opts: MissingOptions = {}
): MissingPremiseResult {
  const maxSets = opts.maxSets ?? 6;
  const cf = conclusionFormula.trim();
  if (!cf) return { status: "empty" };

  const concl = parseOrNull(cf);
  if (!concl) return { status: "unparseable" };

  // Keep only premises that parse; the rest can't take part in a proof.
  const parsed = premiseFormulas.map((f) => ({ src: f.trim(), ast: parseOrNull(f.trim()) }));
  const premiseSrcs = parsed.filter((p) => p.src && p.ast).map((p) => p.src);
  const premiseAsts = parsed.filter((p) => p.ast).map((p) => p.ast!) as FolFormula[];

  // Blank slate → reuse the from-scratch synthesizer verbatim.
  if (premiseSrcs.length === 0) {
    const sets = synthesizePremiseSets(cf, conclusionText, { maxSets }).map((s) => ({
      ...s,
      origin: "fresh" as SetOrigin,
    }));
    return { status: "incomplete", sets };
  }

  // Already resolvable? Then nothing is missing — hand back the proof.
  const already = verifyEntails(premiseSrcs, cf);
  if (already.valid) return { status: "valid", proofNodes: already.nodes };

  const C = fstr(concl);
  const phrase = conclusionText?.trim() || C;
  const existing = new Set(premiseAsts.map((p) => fstr(p)));

  // Names already in play across every premise and the conclusion, so freshly
  // minted rule variables never collide.
  const used = new Set<string>();
  collectNames(concl, used);
  premiseAsts.forEach((p) => collectNames(p, used));

  const raws: Raw[] = [];
  for (const tpl of AB_TEMPLATES) {
    const fresh = makeFresh(new Set(used));
    raws.push(...tpl({ premises: premiseAsts, concl, C, phrase, fresh }));
  }

  const seen = new Map<string, RecommendationSet & { origin: SetOrigin }>();
  for (const raw of raws) {
    const formulas = raw.premises.map((p) => p.formula);

    // Guards: never propose the conclusion itself, nor a premise the author
    // already wrote (that would "complete" nothing).
    if (formulas.some((f) => f === C || existing.has(f))) continue;

    // The combined argument must actually close under the real prover.
    const check = verifyEntails([...premiseSrcs, ...formulas], cf);
    if (!check.valid) continue;

    // A genuine gap-filler needs the author's premises — reward completions that
    // can't prove the conclusion on their own over ones that quietly restate it.
    const standalone = verifyEntails(formulas, cf).valid;
    const holeCount = new Set(raw.premises.flatMap((p) => p.holes.map((h) => h.id))).size;
    const score =
      raw.base +
      (standalone ? 0 : 0.15) +
      (holeCount === 0 ? 0.1 : 0) -
      0.05 * holeCount -
      0.02 * Math.max(0, raw.premises.length - 1);

    const rec: RecommendationSet & { origin: SetOrigin } = {
      schemeId: raw.schemeId,
      label: raw.label,
      premises: raw.premises,
      proofNodes: check.nodes,
      score,
      origin: "completes",
    };
    const key = normKey(raw);
    const prev = seen.get(key);
    if (!prev || rec.score > prev.score) seen.set(key, rec);
  }

  let sets: (RecommendationSet & { origin: SetOrigin })[] = [...seen.values()].sort(
    (a, b) => b.score - a.score
  );

  // Always leave the author a path forward: if few premise-aware completions
  // surfaced, append fresh sub-arguments for the conclusion (ranked below the
  // gap-fillers, since they ignore what's already written).
  if (sets.length < 2) {
    const fresh = synthesizePremiseSets(cf, conclusionText, { maxSets })
      .filter((s) => !s.premises.some((p) => existing.has(p.formula)))
      .map((s) => ({ ...s, score: s.score - 0.5, origin: "fresh" as SetOrigin }));
    const have = new Set(sets.map((s) => normKeyOf(s)));
    for (const f of fresh) if (!have.has(normKeyOf(f))) sets.push(f);
  }

  sets = sets.sort((a, b) => b.score - a.score).slice(0, maxSets);
  return { status: "incomplete", sets };
}

// normKey over an already-built RecommendationSet (mirrors `normKey` on Raw).
function normKeyOf(set: RecommendationSet): string {
  const order: string[] = [];
  for (const p of set.premises)
    for (const h of p.holes) if (!order.includes(h.id)) order.push(h.id);
  const sub = (s: string) => {
    let out = s;
    order.forEach((id, i) => {
      out = out.replace(new RegExp(`\\b${id}\\b`, "g"), `#${i}`);
    });
    return out;
  };
  return set.premises
    .map((p) => sub(p.formula))
    .sort()
    .join(" || ");
}

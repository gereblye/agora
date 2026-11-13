// A compositional, Montague-style parser: natural language → predicate logic.
//
// Unlike the pattern formalizer (formalizeHeuristic.ts), which matches a sentence
// against a handful of whole-sentence templates, this parser works the way
// Montague grammar does: each word carries a denotation in the typed lambda
// calculus, syntax says how to *apply* those denotations to one another, and the
// sentence's formula falls out of beta-reduction. That compositionality buys the
// things templates can't reach — most visibly nested quantifiers with correct
// scope ("every man loves some woman" → all x (Man(x) -> exists y (Woman(y) &
// Loves(x, y)))) and restrictive relative clauses.
//
// The fragment is deliberately small (it is the "light predicate" Level-2 target
// of docs/PLAN.md §9), and honest about it: anything outside the fragment returns
// null, and callers fall back to the pattern formalizer or ask the author. Every
// name the parser coins is validated against the engines' grammar, and the output
// string is the canonical ASCII/keyword form the resolution provers parse.
//
// Pure: no `server-only`, no SDK, no imports — so it runs in the browser (the NL
// mode formalizes premises client-side) and in the tsx tests.

// ---------- semantic representation (typed-lambda terms) ----------
//
// One AST spans individual terms, formulas, and the higher-order functions that
// determiners/verbs denote. `lam`/`app` are the glue; after normalization a
// well-formed sentence leaves only quant/bin/neg/pred over var/const.
type Sem =
  | { k: "var"; name: string }
  | { k: "const"; name: string }
  | { k: "pred"; name: string; args: Sem[] }
  | { k: "neg"; a: Sem }
  | { k: "bin"; op: "&" | "|" | "->" | "<->"; l: Sem; r: Sem }
  | { k: "quant"; q: "all" | "exists"; v: string; body: Sem }
  | { k: "lam"; v: string; body: Sem }
  | { k: "app"; fn: Sem; arg: Sem };

const V = (name: string): Sem => ({ k: "var", name });
const K = (name: string): Sem => ({ k: "const", name });
const Pr = (name: string, args: Sem[]): Sem => ({ k: "pred", name, args });
const Neg = (a: Sem): Sem => ({ k: "neg", a });
const Bin = (op: "&" | "|" | "->" | "<->", l: Sem, r: Sem): Sem => ({ k: "bin", op, l, r });
const Qu = (q: "all" | "exists", v: string, body: Sem): Sem => ({ k: "quant", q, v, body });
const Lam = (v: string, body: Sem): Sem => ({ k: "lam", v, body });
const App = (fn: Sem, arg: Sem): Sem => ({ k: "app", fn, arg });

// Structural parse failure (unknown construction / out-of-grammar name). Thrown
// deep in the parser and caught once at the top, where it becomes a null result.
class ParseError extends Error {}
function fail(msg = "parse"): never {
  throw new ParseError(msg);
}

export type MontagueResult = {
  formula: string; // canonical engine grammar, e.g. "all x (Man(x) -> Mortal(x))"
  level: 1 | 2; // 1 = propositional, 2 = predicate (quantifiers / arity ≥ 1 / constants)
  source: "montague";
};

export function montagueFormalize(text: string): MontagueResult | null {
  const sentence = normalizeInput(text);
  if (!sentence) return null;
  try {
    const ctx = new Ctx();
    const sem = reduce(ctx.parseSentence(tokenize(sentence)));
    const formula = render(sem);
    return { formula, level: level(sem), source: "montague" };
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}

// ---------- tokens & closed-class vocabulary ----------

type Tok = { raw: string; lo: string };

function normalizeInput(text: string): string {
  return text
    .trim()
    .replace(/\bit's\b/gi, "it is")
    .replace(/\bisn't\b/gi, "is not")
    .replace(/\baren't\b/gi, "are not")
    .replace(/\bwasn't\b/gi, "was not")
    .replace(/\bweren't\b/gi, "were not")
    .replace(/\bdoesn't\b/gi, "does not")
    .replace(/\bdon't\b/gi, "do not")
    .replace(/\bdidn't\b/gi, "did not")
    .replace(/\s+/g, " ")
    .replace(/\.+$/, "")
    .trim();
}

function tokenize(s: string): Tok[] {
  // "if P, Q" with no explicit "then" reads as "if P then Q".
  let t = s;
  if (/^if\b/i.test(t) && !/\bthen\b/i.test(t) && t.includes(",")) {
    t = t.replace(",", " then ");
  }
  return t
    .split(/\s+/)
    .map((w) => w.replace(/^[^A-Za-z0-9'-]+|[^A-Za-z0-9'-]+$/g, ""))
    .filter(Boolean)
    .map((raw) => ({ raw, lo: raw.toLowerCase() }));
}

const DET_UNIV = new Set(["all", "every", "each"]);
const DET_EXIST = new Set(["some", "a", "an", "the", "any"]);
const DET_NEG = new Set(["no"]);
const ARTICLE = new Set(["a", "an", "the"]);
const COPULA = new Set(["is", "are", "was", "were", "am", "be"]);
const COPULA_PLURAL = new Set(["are", "were"]);
const AUX = new Set(["do", "does", "did"]);
const REL = new Set(["who", "that", "which"]);
const EXPLETIVE = new Set(["it", "there"]);
const FUNCTION_WORDS = new Set([
  ...DET_UNIV, ...DET_EXIST, ...DET_NEG, ...COPULA, ...AUX, ...REL, ...EXPLETIVE,
  "not", "and", "or", "if", "then",
]);

const isDet = (t?: Tok) => !!t && (DET_UNIV.has(t.lo) || DET_EXIST.has(t.lo) || DET_NEG.has(t.lo));
const detKind = (lo: string): "univ" | "exist" | "neg" =>
  DET_UNIV.has(lo) ? "univ" : DET_NEG.has(lo) ? "neg" : "exist";
const isCapitalized = (t: Tok) => /^[A-Z]/.test(t.raw) && !FUNCTION_WORDS.has(t.lo);

// ---------- naming (word → in-grammar symbol) ----------

const IRREGULAR: Record<string, string> = {
  men: "man", women: "woman", people: "person", children: "child",
  feet: "foot", teeth: "tooth", mice: "mouse", geese: "goose",
};
function singular(word: string): string {
  const w = word.toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (/ies$/.test(w)) return w.slice(0, -3) + "y";
  if (/(ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && w.length > 3 && !/ss$/.test(w)) return w.slice(0, -1);
  return w;
}

const PRED_NAME = /^[A-Z][A-Za-z0-9]*$/;
const CONST_NAME = /^[a-z][a-z0-9_]*$/;

// CamelCase predicate name from one word; validated so a clicked/stored formula
// is never one the prover would reject.
function camel(word: string): string {
  const w = word.replace(/[^A-Za-z0-9]/g, "");
  if (!w) fail("empty predicate");
  const name = w[0].toUpperCase() + w.slice(1).toLowerCase();
  if (!PRED_NAME.test(name)) fail(`bad predicate ${name}`);
  return name;
}
const nounName = (w: string) => camel(singular(w)); // men -> Man, dogs -> Dog
const wordName = (w: string) => camel(w); // adjectives/verbs keep surface form: loves -> Loves

function constName(words: string[]): string {
  const name = words
    .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ""))
    .filter(Boolean)
    .join("_");
  if (!CONST_NAME.test(name)) fail(`bad constant ${name}`);
  return name;
}

// ---------- lexical denotations ----------
//
// Determiners/proper nouns are generalized quantifiers (type <<e,t>,t>); common
// nouns, adjectives and verb phrases are properties (<e,t>). The parser only ever
// *applies* these, so getting the denotations right is the whole game.

// Per-parse fresh-name supply: bound individual variables come from a readable
// pool in parse order (subject before object → x before y); the throwaway lambda
// variables that the higher-order denotations introduce are "_"-prefixed and are
// always substituted away before rendering.
const INDIV_POOL = ["x", "y", "z", "w", "u", "v"];
class Ctx {
  private indiv = 0;
  private tmp = 0;
  freshIndiv(): string {
    const i = this.indiv++;
    return i < INDIV_POOL.length ? INDIV_POOL[i] : `x${i}`;
  }
  freshTmp(tag: string): string {
    return `_${tag}${this.tmp++}`;
  }

  // every/all/each: λP.λQ. all x (P(x) -> Q(x));  some/a/the: λP.λQ. exists x (P(x) & Q(x));
  // no: λP.λQ. all x (P(x) -> ~Q(x)).
  det(kind: "univ" | "exist" | "neg"): Sem {
    const p = this.freshTmp("P");
    const q = this.freshTmp("Q");
    const x = this.freshIndiv();
    const px = App(V(p), V(x));
    const qx = App(V(q), V(x));
    const body =
      kind === "exist"
        ? Qu("exists", x, Bin("&", px, qx))
        : kind === "neg"
          ? Qu("all", x, Bin("->", px, Neg(qx)))
          : Qu("all", x, Bin("->", px, qx));
    return Lam(p, Lam(q, body));
  }

  // "Socrates" : λR. R(socrates)
  properNoun(words: string[]): Sem {
    const r = this.freshTmp("R");
    return Lam(r, App(V(r), K(constName(words))));
  }

  // "man" : λu. Man(u)   (singularized);  adjective "mortal" : λu. Mortal(u)
  property(name: string): Sem {
    const u = this.freshTmp("c");
    return Lam(u, Pr(name, [V(u)]));
  }

  // Restrictive relative clause: combine a noun property with a VP property,
  // "man who walks" : λu. (Man(u) & Walks(u)).
  conjoin(a: Sem, b: Sem): Sem {
    const u = this.freshTmp("c");
    return Lam(u, Bin("&", App(a, V(u)), App(b, V(u))));
  }

  // Intransitive VP "walks" : λu. Walks(u)  (optionally negated).
  intransVP(verb: string, negated: boolean): Sem {
    const u = this.freshTmp("c");
    const atom = Pr(wordName(verb), [V(u)]);
    return Lam(u, negated ? Neg(atom) : atom);
  }

  // Transitive VP "loves <obj>" : λs. OBJ(λo. Loves(s, o))  (object's quantifier
  // scopes inside the subject's — the source of correct nested-quantifier scope).
  transVP(verb: string, objGQ: Sem, negated: boolean): Sem {
    const s = this.freshTmp("s");
    const o = this.freshTmp("o");
    const atom = Pr(wordName(verb), [V(s), V(o)]);
    const rel = Lam(o, negated ? Neg(atom) : atom);
    return Lam(s, App(objGQ, rel));
  }

  // ---------- recursive-descent parser over the fragment ----------

  parseSentence(toks: Tok[]): Sem {
    if (!toks.length) fail("empty");

    // "it is not the case that S" → ~S
    const lead = toks.map((t) => t.lo);
    if (lead.slice(0, 6).join(" ") === "it is not the case that") {
      return Neg(this.parseSentence(toks.slice(6)));
    }

    // "if S1 then S2" → S1 -> S2
    if (toks[0].lo === "if") {
      const ti = toks.findIndex((t) => t.lo === "then");
      if (ti > 1 && ti < toks.length - 1) {
        return Bin("->", this.parseSentence(toks.slice(1, ti)), this.parseSentence(toks.slice(ti + 1)));
      }
    }

    // Sentence-level "and"/"or", only when both halves parse as sentences.
    for (const [lo, op] of [["and", "&"], ["or", "|"]] as const) {
      const i = toks.findIndex((t) => t.lo === lo);
      if (i > 0 && i < toks.length - 1) {
        const split = tryBoth(
          () => this.parseSentence(toks.slice(0, i)),
          () => this.parseSentence(toks.slice(i + 1))
        );
        if (split) return Bin(op, split[0], split[1]);
      }
    }

    return this.parseClause(toks);
  }

  private parseClause(toks: Tok[]): Sem {
    // Expletive subject: "it is raining" / "there is a storm" → whole-clause atom.
    if (EXPLETIVE.has(toks[0].lo)) {
      return this.parseProposition(toks.slice(1));
    }

    const [subjGQ, i] = this.parseSubject(toks);
    const [vp, j] = this.parseVP(toks, i, /*simple*/ false);
    if (j !== toks.length) fail("trailing tokens");
    return App(subjGQ, vp);
  }

  // Subject noun phrase → a generalized quantifier, plus the next index.
  private parseSubject(toks: Tok[]): [Sem, number] {
    const t = toks[0];

    if (isDet(t)) {
      const [cn, i] = this.parseNominal(toks, 1);
      return [App(this.det(detKind(t.lo)), cn), i];
    }

    // A leading capitalized run is a proper noun — unless a plural copula follows
    // ("Dogs are loyal"), which marks a bare-plural common noun read generically.
    if (isCapitalized(t)) {
      let i = 0;
      const words: string[] = [];
      while (i < toks.length && isCapitalized(toks[i])) words.push(toks[i++].raw);
      const next = toks[i];
      if (!(next && COPULA_PLURAL.has(next.lo))) {
        return [this.properNoun(words), i];
      }
    }

    // Bare common-noun subject → generic, read as a universal ("Dogs are loyal"
    // ≈ "every dog is loyal"): λQ. all x (Dog(x) -> Q(x)).
    const [cn, i] = this.parseNominal(toks, 0);
    return [App(this.det("univ"), cn), i];
  }

  // A nominal: a common noun, optionally restricted by a relative clause.
  private parseNominal(toks: Tok[], start: number): [Sem, number] {
    const head = toks[start];
    if (!head || isDet(head) || COPULA.has(head.lo) || AUX.has(head.lo)) fail("expected noun");
    let cn = this.property(nounName(head.raw));
    let i = start + 1;
    if (toks[i] && REL.has(toks[i].lo)) {
      const [vp, j] = this.parseVP(toks, i + 1, /*simple*/ true);
      cn = this.conjoin(cn, vp);
      i = j;
    }
    return [cn, i];
  }

  // A verb phrase → a property (λx. …), plus the next index. `simple` (used inside
  // relative clauses) forbids a transitive object so the main verb isn't consumed.
  private parseVP(toks: Tok[], i: number, simple: boolean): [Sem, number] {
    const head = toks[i];
    if (!head) fail("expected verb phrase");

    // copula [not] (a|an|the)? <adjective | noun>
    if (COPULA.has(head.lo)) {
      const plural = COPULA_PLURAL.has(head.lo);
      let j = i + 1;
      let negated = false;
      if (toks[j]?.lo === "not") {
        negated = true;
        j++;
      }
      let hadArticle = false;
      if (toks[j] && ARTICLE.has(toks[j].lo)) {
        hadArticle = true;
        j++;
      }
      const w = toks[j];
      if (!w) fail("expected predicate");
      j++;
      // Noun vs. adjective: an article ("is a man") or a bare plural ("are dogs")
      // marks a noun (singularize); otherwise it's an adjective ("is mortal").
      const isNoun = hadArticle || (plural && /s$/.test(w.lo) && !/ss$/.test(w.lo));
      const name = isNoun ? nounName(w.raw) : wordName(w.raw);
      const u = this.freshTmp("c");
      const atom = Pr(name, [V(u)]);
      return [Lam(u, negated ? Neg(atom) : atom), j];
    }

    // aux [not] <verb> [object]
    if (AUX.has(head.lo)) {
      let j = i + 1;
      let negated = false;
      if (toks[j]?.lo === "not") {
        negated = true;
        j++;
      }
      const verb = toks[j];
      if (!verb) fail("expected verb");
      j++;
      if (!simple && j < toks.length) {
        const [obj, k] = this.parseObject(toks, j);
        return [this.transVP(verb.raw, obj, negated), k];
      }
      return [this.intransVP(verb.raw, negated), j];
    }

    // bare verb [object]
    const verb = head;
    if (isDet(verb)) fail("expected verb");
    let j = i + 1;
    if (!simple && j < toks.length) {
      const [obj, k] = this.parseObject(toks, j);
      return [this.transVP(verb.raw, obj, false), k];
    }
    return [this.intransVP(verb.raw, false), j];
  }

  // An object noun phrase → a generalized quantifier (proper noun or Det+nominal).
  private parseObject(toks: Tok[], i: number): [Sem, number] {
    const t = toks[i];
    if (isDet(t)) {
      const [cn, j] = this.parseNominal(toks, i + 1);
      return [App(this.det(detKind(t.lo)), cn), j];
    }
    if (isCapitalized(t)) {
      let j = i;
      const words: string[] = [];
      while (j < toks.length && isCapitalized(toks[j])) words.push(toks[j++].raw);
      return [this.properNoun(words), j];
    }
    fail("expected object");
  }

  // Expletive clause body: a copula/verb phrase read as a 0-ary (whole-clause)
  // atom, "is raining" → Raining, "is not cold" → ~Cold.
  private parseProposition(toks: Tok[]): Sem {
    let i = 0;
    let negated = false;
    if (toks[i] && COPULA.has(toks[i].lo)) i++;
    if (toks[i]?.lo === "not") {
      negated = true;
      i++;
    }
    if (toks[i] && ARTICLE.has(toks[i].lo)) i++;
    const w = toks[i];
    if (!w || i !== toks.length - 1) fail("expected atom");
    const atom = Pr(wordName(w.raw), []);
    return negated ? Neg(atom) : atom;
  }
}

function tryBoth(a: () => Sem, b: () => Sem): [Sem, Sem] | null {
  try {
    return [a(), b()];
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
}

// ---------- beta-reduction ----------

function freeVars(e: Sem, acc: Set<string> = new Set()): Set<string> {
  switch (e.k) {
    case "var":
      acc.add(e.name);
      return acc;
    case "const":
      return acc;
    case "pred":
      e.args.forEach((a) => freeVars(a, acc));
      return acc;
    case "neg":
      return freeVars(e.a, acc);
    case "bin":
      freeVars(e.l, acc);
      return freeVars(e.r, acc);
    case "quant":
    case "lam": {
      const inner = freeVars(e.body);
      inner.delete(e.v);
      inner.forEach((n) => acc.add(n));
      return acc;
    }
    case "app":
      freeVars(e.fn, acc);
      return freeVars(e.arg, acc);
  }
}

let gensym = 0;
// Capture-avoiding substitution of `s` for free `x` in `e`.
function subst(e: Sem, x: string, s: Sem): Sem {
  switch (e.k) {
    case "var":
      return e.name === x ? s : e;
    case "const":
      return e;
    case "pred":
      return Pr(e.name, e.args.map((a) => subst(a, x, s)));
    case "neg":
      return Neg(subst(e.a, x, s));
    case "bin":
      return Bin(e.op, subst(e.l, x, s), subst(e.r, x, s));
    case "quant":
    case "lam": {
      if (e.v === x) return e; // x is re-bound here; nothing free below
      let v = e.v;
      let body = e.body;
      if (freeVars(s).has(v)) {
        // Would capture a free var of s — alpha-rename the binder first.
        const fresh = `${v}$${gensym++}`;
        body = subst(body, v, V(fresh));
        v = fresh;
      }
      const sub = subst(body, x, s);
      return e.k === "lam" ? Lam(v, sub) : Qu(e.q, v, sub);
    }
    case "app":
      return App(subst(e.fn, x, s), subst(e.arg, x, s));
  }
}

// Normal-order reduction to beta-normal form. The fragment's terms are strongly
// normalizing (no recursion), so this terminates; the guard is pure paranoia.
function reduce(e: Sem, fuel = { n: 100000 }): Sem {
  if (fuel.n-- <= 0) fail("reduction budget");
  switch (e.k) {
    case "app": {
      const fn = reduce(e.fn, fuel);
      if (fn.k === "lam") return reduce(subst(fn.body, fn.v, e.arg), fuel);
      return App(fn, reduce(e.arg, fuel));
    }
    case "lam":
      return Lam(e.v, reduce(e.body, fuel));
    case "quant":
      return Qu(e.q, e.v, reduce(e.body, fuel));
    case "neg":
      return Neg(reduce(e.a, fuel));
    case "bin":
      return Bin(e.op, reduce(e.l, fuel), reduce(e.r, fuel));
    case "pred":
      return Pr(e.name, e.args.map((a) => reduce(a, fuel)));
    default:
      return e;
  }
}

// ---------- rendering to engine grammar ----------

const PREC: Record<string, number> = { "<->": 1, "->": 2, "|": 3, "&": 4 };

function renderTerm(t: Sem): string {
  if (t.k === "var" || t.k === "const") return t.name;
  fail("non-term in argument position");
}

type R = { s: string; prec: number; quant: boolean };

function renderF(e: Sem): R {
  switch (e.k) {
    case "pred":
      return {
        s: e.args.length ? `${e.name}(${e.args.map(renderTerm).join(", ")})` : e.name,
        prec: 10,
        quant: false,
      };
    case "neg": {
      const inner = renderF(e.a);
      const s = inner.quant || inner.prec < 10 ? `(${inner.s})` : inner.s;
      return { s: `~${s}`, prec: 10, quant: false };
    }
    case "bin": {
      const p = PREC[e.op];
      const l = renderF(e.l);
      const r = renderF(e.r);
      const ls = l.quant || l.prec < p ? `(${l.s})` : l.s;
      // A quantifier as the right operand extends to the end unambiguously, so it
      // needs no parentheses ("A -> exists y (...)").
      const rs = r.quant ? r.s : r.prec < p ? `(${r.s})` : r.s;
      return { s: `${ls} ${e.op} ${rs}`, prec: p, quant: false };
    }
    case "quant":
      return { s: `${e.q} ${e.v} (${renderF(e.body).s})`, prec: 0, quant: true };
    default:
      // A residual lam/app/var means the sentence fell outside the fragment.
      fail("not a formula");
  }
}

function render(e: Sem): string {
  return renderF(e).s;
}

function level(e: Sem): 1 | 2 {
  let predicate = false;
  const walk = (n: Sem): void => {
    switch (n.k) {
      case "quant":
        predicate = true;
        return;
      case "const":
        predicate = true;
        return;
      case "pred":
        if (n.args.length > 0) predicate = true;
        n.args.forEach(walk);
        return;
      case "neg":
        return walk(n.a);
      case "bin":
        walk(n.l);
        return walk(n.r);
      default:
        return;
    }
  };
  walk(e);
  return predicate ? 2 : 1;
}

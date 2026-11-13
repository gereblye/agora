// Deterministic natural-language → formula fallback (docs/PLAN.md §9).
//
// A small pattern parser that turns a plain-English claim into a candidate
// formula in the engines' grammar. It is the offline source for the formalizer
// (formalize.ts, when no LLM key is set) and the seed for the predicate-set
// recommender's heuristic path (predicates.ts) — both of which validate the
// result through the real parser before using it.
//
// Pure (no `server-only`, no SDK) so it runs anywhere, including the tsx tests.
// Whatever it produces is still a *candidate*: the caller parses it and discards
// anything the engine would reject.

const ARTICLE = /^(?:an?|the)\s+/i;

function cleanNl(s: string): string {
  return s.trim().replace(/\.+$/, "").replace(/\s+/g, " ");
}

function tokens(s: string): string[] {
  return s
    .replace(/[^A-Za-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

// A naive singularizer so "all men are mortal" keys off Man, not Mens.
const IRREGULAR: Record<string, string> = {
  men: "man",
  women: "woman",
  people: "person",
  children: "child",
  feet: "foot",
  teeth: "tooth",
  mice: "mouse",
};
function singular(word: string): string {
  const w = word.toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (/ies$/.test(w)) return w.slice(0, -3) + "y";
  if (/(ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && w.length > 3) return w.slice(0, -1);
  return w;
}

// CamelCase predicate name from a phrase: "a man" -> Man, "is wet" -> Wet.
function toPred(s: string, opts: { singular?: boolean } = {}): string | null {
  const ts = tokens(s.replace(ARTICLE, ""));
  if (!ts.length) return null;
  const parts = opts.singular ? ts.map((t, i) => (i === ts.length - 1 ? singular(t) : t)) : ts;
  const id = parts
    .map((t) => t.replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean)
    .map((t) => t[0].toUpperCase() + t.slice(1).toLowerCase())
    .join("");
  return /^[A-Za-z_]/.test(id) ? id : null;
}

// snake_case constant from a phrase: "the ground" -> the_ground.
function toConst(s: string): string | null {
  const ts = tokens(s.replace(ARTICLE, ""));
  if (!ts.length) return null;
  const id = ts
    .map((t) => t.replace(/[^A-Za-z0-9]/g, "").toLowerCase())
    .filter(Boolean)
    .join("_");
  return /^[A-Za-z_]/.test(id) ? id : null;
}

// Propositional atom for a whole clause: "it is raining" -> ItIsRaining.
function toAtom(s: string): string | null {
  return toPred(s);
}

function wrap(f: string): string {
  return /\s(?:->|<->|&|\|)\s/.test(f) ? `(${f})` : f;
}

// Formalize one simple clause (no top-level if/and/or — those are peeled off by
// heuristicFormalize first).
function clause(s: string): string | null {
  const c = cleanNl(s);
  let m: RegExpMatchArray | null;

  if ((m = c.match(/^(?:all|every|each)\s+(.+?)\s+(?:is|are)\s+(?:an?\s+)?(.+)$/i))) {
    const subj = toPred(m[1], { singular: true });
    const pred = toPred(m[2], { singular: true });
    if (subj && pred) return `all x (${subj}(x) -> ${pred}(x))`;
  }
  if ((m = c.match(/^no\s+(.+?)\s+(?:is|are)\s+(?:an?\s+)?(.+)$/i))) {
    const subj = toPred(m[1], { singular: true });
    const pred = toPred(m[2], { singular: true });
    if (subj && pred) return `all x (${subj}(x) -> ~${pred}(x))`;
  }
  if (
    (m = c.match(
      /^(?:some|there\s+(?:is|are|exists?))\s+(.+?)\s+(?:is|are|who\s+(?:is|are))\s+(?:an?\s+)?(.+)$/i
    ))
  ) {
    const subj = toPred(m[1], { singular: true });
    const pred = toPred(m[2], { singular: true });
    if (subj && pred) return `exists x (${subj}(x) & ${pred}(x))`;
  }
  // Singular predication about a named subject: "<subject> is [not] [a] <pred>".
  // A dummy/expletive subject ("it is raining", "there is a storm") has no real
  // individual to predicate of, so fall through to a whole-clause atom instead.
  if ((m = c.match(/^(.+?)\s+(?:is|are|was|were)\s+(not\s+)?(?:an?\s+)?(.+)$/i))) {
    const subject = m[1].trim();
    const neg = m[2] ? "~" : "";
    const pred = toPred(m[3], { singular: true });
    if (!/^(?:it|there|this|that|these|those)$/i.test(subject)) {
      const cst = toConst(subject);
      if (cst && pred) return `${neg}${pred}(${cst})`;
    } else if (pred) {
      // "it is [not] raining" -> [~]Raining
      return `${neg}${pred}`;
    }
  }
  const atom = toAtom(c);
  return atom ? atom : null;
}

export function heuristicFormalize(nl: string): string | null {
  const c = cleanNl(nl);
  let m: RegExpMatchArray | null;

  if (
    (m = c.match(/^if\s+(.+?)\s*,?\s*then\s+(.+)$/i)) ||
    (m = c.match(/^if\s+(.+?),\s*(.+)$/i))
  ) {
    const p = clause(m[1]);
    const q = clause(m[2]);
    if (p && q) return `${wrap(p)} -> ${wrap(q)}`;
  }

  if ((m = c.match(/^(?:it is not the case that|it's not the case that)\s+(.+)$/i))) {
    const inner = clause(m[1]);
    if (inner) return `~${wrap(inner)}`;
  }

  // Top-level conjunction / disjunction between two clause-like halves.
  for (const [re, op] of [
    [/\s+and\s+/i, "&"],
    [/\s+or\s+/i, "|"],
  ] as const) {
    const parts = c.split(re);
    if (
      parts.length === 2 &&
      parts.every((p) => /\s(?:is|are|was|were)\s|\b(?:all|every|some|no)\b/i.test(p))
    ) {
      const l = clause(parts[0]);
      const r = clause(parts[1]);
      if (l && r) return `${wrap(l)} ${op} ${wrap(r)}`;
    }
  }

  return clause(c);
}

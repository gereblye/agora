import { proveArgument, parseFormula, type ProofNode } from "./logic/resolution";
import { proveArgumentFol, parseFol } from "./logic/resolutionFol";
import { isFirstOrder } from "./logic/notation";
import { montagueFormalize } from "./logic/montague";

// Runs all three parsers over one argument and resolves with each independently,
// so the arguments page can show what each reading produces side by side (the
// §9 comparison the single-verdict argumentProof.ts can't surface):
//
//   • propositional — parses each stored formalization under the propositional
//     grammar (parseFormula) and resolves with the propositional prover. A
//     first-order formalization (quantifiers / predicate application) is out of
//     this grammar and shows up as a parse failure.
//   • first-order   — parses each stored formalization under the FOL grammar
//     (parseFol, a superset) and resolves with the first-order prover.
//   • montague      — ignores the stored formula and derives one compositionally
//     from each statement's natural-language text, then dispatches prop/FOL from
//     the shape of what it derived.
//
// Each parser reports its per-statement output (or why it couldn't produce one)
// plus a verdict, with no parser's failure affecting another's.

export type ParserId = "propositional" | "first-order" | "montague";

// One statement as a given parser read it: the source text, the formula the
// parser accepted/derived (null on failure), and the failure reason if any.
export type ParserLine = {
  text: string;
  formula: string | null;
  error?: string;
};

export type ParserVerdict =
  | { kind: "valid"; logic: "propositional" | "first-order"; nodes: ProofNode[] }
  | { kind: "countermodel"; atoms: string[]; countermodel: Record<string, boolean> }
  | { kind: "saturated" } // FOL: search complete, genuinely invalid
  | { kind: "unknown" } // FOL: hit the resource bound
  | { kind: "incomplete"; reason: string } // not every statement parsed
  | { kind: "error"; message: string };

export type ParserRun = {
  parser: ParserId;
  label: string;
  premises: ParserLine[];
  conclusion: ParserLine;
  verdict: ParserVerdict;
};

type StmtInput = { canonicalText: string; formalization: string | null };
type ArgInput = {
  conclusion: StmtInput;
  premises: { statement: StmtInput }[];
};

const LABELS: Record<ParserId, string> = {
  propositional: "Propositional",
  "first-order": "First-order",
  montague: "Montague (natural language)",
};

// Resolve a parser's lines. If any statement failed to parse the set is
// incomplete and no proof is attempted; otherwise the prover is chosen by
// `logic` ("auto" sniffs the derived formulas, as argumentProof.ts does).
function runProof(
  premises: ParserLine[],
  conclusion: ParserLine,
  logic: "propositional" | "first-order" | "auto",
): ParserVerdict {
  const unparsed = [...premises, conclusion].filter((l) => !l.formula).length;
  if (unparsed > 0) {
    return { kind: "incomplete", reason: `${unparsed} statement(s) did not parse` };
  }
  const premiseForms = premises.map((l) => l.formula as string);
  const conclusionForm = conclusion.formula as string;
  const firstOrder =
    logic === "auto" ? [...premiseForms, conclusionForm].some(isFirstOrder) : logic === "first-order";

  try {
    if (firstOrder) {
      const r = proveArgumentFol(premiseForms, conclusionForm);
      if (r.valid) return { kind: "valid", logic: "first-order", nodes: r.nodes };
      return r.kind === "saturated" ? { kind: "saturated" } : { kind: "unknown" };
    }
    const r = proveArgument(premiseForms, conclusionForm);
    if (r.valid) return { kind: "valid", logic: "propositional", nodes: r.nodes };
    return { kind: "countermodel", atoms: r.atoms, countermodel: r.countermodel };
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}

// Propositional / first-order: the "output" is the stored formalization, kept
// only when the parser's grammar actually accepts it.
function symbolicRun(arg: ArgInput, parser: "propositional" | "first-order"): ParserRun {
  const parse = parser === "propositional" ? parseFormula : parseFol;
  const line = (s: StmtInput): ParserLine => {
    if (!s.formalization) {
      return { text: s.canonicalText, formula: null, error: "no formalization" };
    }
    try {
      parse(s.formalization);
      return { text: s.canonicalText, formula: s.formalization };
    } catch (e) {
      return {
        text: s.canonicalText,
        formula: null,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  };
  const premises = arg.premises.map((p) => line(p.statement));
  const conclusion = line(arg.conclusion);
  return { parser, label: LABELS[parser], premises, conclusion, verdict: runProof(premises, conclusion, parser) };
}

// Montague: derive the formula from the natural-language text; out-of-fragment
// sentences yield no formula (the parser is honest about its small grammar).
function montagueRun(arg: ArgInput): ParserRun {
  const line = (s: StmtInput): ParserLine => {
    const r = montagueFormalize(s.canonicalText);
    if (!r) return { text: s.canonicalText, formula: null, error: "outside the fragment" };
    return { text: s.canonicalText, formula: r.formula };
  };
  const premises = arg.premises.map((p) => line(p.statement));
  const conclusion = line(arg.conclusion);
  return {
    parser: "montague",
    label: LABELS.montague,
    premises,
    conclusion,
    verdict: runProof(premises, conclusion, "auto"),
  };
}

export function runAllParsers(arg: ArgInput): ParserRun[] {
  return [symbolicRun(arg, "propositional"), symbolicRun(arg, "first-order"), montagueRun(arg)];
}

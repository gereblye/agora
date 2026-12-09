// Pure core of the natural-language argument recommender (docs/PLAN.md §9).
//
// Given a conclusion in plain English, propose the *premises* of a short,
// deductively valid argument for it — entirely in natural language, with no
// formalization required. This is the NL counterpart to the reverse-resolution
// recommender (reverseResolution.ts): that one needs the conclusion's formula
// and returns formal premise sets; this one works straight from the sentence, so
// an author who hasn't formalized anything still gets a scaffold to fill in.
//
// The offline heuristic here plus the shared validation live free of
// `server-only` and any SDK, so they run in the tsx tests and so the structural
// guarantees (2+ non-empty premises, bounded length) are exercised without a
// network. The server-only shell (argument.ts) adds the SmolLM2 call on top.

export type NlPremise = { text: string };

export type NlArgument = {
  scheme: string; // readable scheme name, e.g. "modus ponens", "syllogism", ""
  premises: NlPremise[]; // the suggested premises, in plain English
  source: "llm" | "heuristic";
};

export const MAX_PREMISES = 6;
export const MAX_PREMISE_LEN = 300;

// A placeholder the author replaces with a real claim. Written as plain English
// in brackets (not a formula identifier) since these premises are never parsed —
// they drop straight into the builder's free-text fields.
const REASON = "[a supporting reason]";
const CATEGORY = "[category]";

function cleanNl(s: string): string {
  return s.trim().replace(/\s+/g, " ").replace(/\s*\.+$/, "");
}

// Validate and tidy a raw premise list (from either source): trim, drop empties,
// cap length, de-duplicate, and bound the count. Returns [] if nothing survives.
export function sanitizePremises(raw: unknown[]): NlPremise[] {
  const seen = new Set<string>();
  const out: NlPremise[] = [];
  for (const r of raw) {
    const text = String(r ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_PREMISE_LEN);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text });
    if (out.length >= MAX_PREMISES) break;
  }
  return out;
}

// Offline path: build a scaffold argument from the conclusion's sentence shape.
// Two schemes, chosen by a shallow pattern:
//   - "<subject> is/are <predicate>" -> a syllogism (introduce a category);
//   - anything else                  -> modus ponens (introduce a reason).
// Every premise is a readable sentence with a bracketed blank for the author to
// fill; once filled, both schemes are deductively valid by construction.
export function heuristicArgument(nl: string): NlArgument | null {
  const c = cleanNl(nl);
  if (!c) return null;

  const m = c.match(/^(.+?)\s+(?:is|are)\s+(.+)$/i);
  if (m) {
    const subject = m[1].trim();
    const predicate = m[2].trim();
    // Expletive/dummy subjects ("it is raining") have no individual to slot into
    // a syllogism — fall through to the conditional scaffold for those.
    if (predicate && !/^(?:it|there|this|that|these|those)$/i.test(subject)) {
      return {
        scheme: "syllogism",
        premises: sanitizePremises([
          `Every ${CATEGORY} is ${predicate}.`,
          `${capitalize(subject)} is a ${CATEGORY}.`,
        ]),
        source: "heuristic",
      };
    }
  }

  return {
    scheme: "modus ponens",
    premises: sanitizePremises([
      `If ${REASON} holds, then it follows that ${lowerFirst(c)}.`,
      `${capitalize(REASON)} holds.`,
    ]),
    source: "heuristic",
  };
}

// Capitalize the first letter, leaving a bracketed placeholder's bracket in
// place ("[a reason]" -> "[A reason]").
function capitalize(s: string): string {
  const i = s.search(/[A-Za-z]/);
  if (i < 0) return s;
  return s.slice(0, i) + s[i].toUpperCase() + s.slice(i + 1);
}

// Lowercase a leading ordinary word so the conclusion reads naturally after
// "then it follows that …", but leave an all-caps / proper-noun start ("Socrates",
// "I") untouched.
function lowerFirst(s: string): string {
  const first = s.split(/\s+/)[0] ?? "";
  if (/^[A-Z][a-z]/.test(first) && !/^[A-Z]{2,}/.test(first)) {
    // Likely a proper noun (capital then lowercase) — keep it as written.
    return s;
  }
  return s.charAt(0).toLowerCase() + s.slice(1);
}

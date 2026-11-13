"""Prompt construction and completion parsing for the RL rollout.

The policy's task mirrors Agora's argument recommender (src/lib/logic/argument.ts),
but tightened for RL: given a conclusion, emit the *formalized* premises of a
short, deductively valid argument for it, in the resolution engine's mini-grammar.
Working in formulas (not plain English) keeps the reward self-contained — the
reward server can run resolution directly on the model's output, with no second
LLM formalizer in the loop.

Grammar the engines parse (see src/lib/logic/resolution.ts, resolutionFol.ts):
  propositional : atoms are identifiers; ~ (not) & (and) | (or) -> (implies) <-> (iff)
  first-order   : predicates Mortal(x), constants socrates, quantifiers `all x` / `exists x`
"""
from __future__ import annotations

import json
from typing import Any

SYSTEM = (
    "You formalize arguments for an argument-mapping tool. Given a conclusion and its "
    "logical formula, give the premises of a short, deductively valid argument for it, "
    "written in the same formal grammar. Use ~ & | -> <-> for connectives, Pred(x) for "
    "predicates, lowercase constants, and `all x` / `exists x` for quantifiers. "
    "Reply with ONE line of JSON only, of the form {\"premises\": [\"...\", \"...\"]}."
)

_SHOTS = [
    {
        "conclusion_nl": "Socrates is mortal.",
        "conclusion_formula": "Mortal(socrates)",
        "premises": ["all x (Man(x) -> Mortal(x))", "Man(socrates)"],
    },
    {
        "conclusion_nl": "The ground is wet.",
        "conclusion_formula": "wet",
        "premises": ["rain -> wet", "rain"],
    },
    {
        "conclusion_nl": "The streets are flooded.",
        "conclusion_formula": "flooded",
        "premises": ["heavyrain -> flooded", "heavyrain"],
    },
]


def _turn(conclusion_nl: str, conclusion_formula: str, premises: list[str] | None) -> str:
    head = f'Conclusion: "{conclusion_nl}"\nFormula: {conclusion_formula}\nJSON:'
    if premises is None:
        return head
    return head + " " + json.dumps({"premises": premises})


def build_prompt(conclusion_nl: str, conclusion_formula: str) -> str:
    """Few-shot prompt whose final `JSON:` the model completes."""
    shots = "\n\n".join(
        _turn(s["conclusion_nl"], s["conclusion_formula"], s["premises"]) for s in _SHOTS
    )
    return f"{SYSTEM}\n\n{shots}\n\n{_turn(conclusion_nl, conclusion_formula, None)}"


def _first_json_object(raw: str) -> dict[str, Any] | None:
    """Pull the first balanced {...} out of the completion (it may run on into the
    next turn), mirroring parseArgumentJson in src/lib/logic/argument.ts."""
    start = raw.find("{")
    if start < 0:
        return None
    depth = 0
    for i in range(start, len(raw)):
        if raw[i] == "{":
            depth += 1
        elif raw[i] == "}":
            depth -= 1
            if depth == 0:
                try:
                    obj = json.loads(raw[start : i + 1])
                except json.JSONDecodeError:
                    return None
                return obj if isinstance(obj, dict) else None
    return None


MAX_PREMISES = 6


def parse_premises(completion: str) -> list[str]:
    """Extract the premise formulas from a model completion. Returns [] on failure
    (the reward server then applies the no-premises / unparsable penalty)."""
    obj = _first_json_object(completion)
    if not obj:
        return []
    raw = obj.get("premises")
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for p in raw[:MAX_PREMISES]:
        s = str(p).strip()
        if s:
            out.append(s)
    return out

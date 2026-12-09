"""Load the conclusions dataset and render it into GRPO prompts.

Each row is a conclusion (natural language + its formula). The prompt asks the
policy for formalized premises; the conclusion formula travels alongside as
metadata so the reward function can run resolution against it.

To grow the dataset from the live app, run `npm run rl:export`
(rl/export_dataset.ts): it pulls published, formalized statements from the Prisma
DB into this same JSONL shape (id, conclusion_nl, conclusion_formula, level).
"""
from __future__ import annotations

import json
from pathlib import Path

from datasets import Dataset

from .config import load_config, resolve_path
from .prompts import build_prompt


def load_rows(path: str | Path | None = None) -> list[dict]:
    cfg = load_config()
    p = Path(path) if path else resolve_path(cfg["dataset"]["path"])
    rows: list[dict] = []
    with open(p, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    if not rows:
        raise ValueError(f"no rows in dataset {p}")
    return rows


def build_dataset(path: str | Path | None = None) -> Dataset:
    """A HF Dataset with a `prompt` column (for GRPO) plus the conclusion formula
    carried through as metadata for the reward function."""
    rows = load_rows(path)
    records = [
        {
            "prompt": build_prompt(r["conclusion_nl"], r["conclusion_formula"]),
            "conclusion_formula": r["conclusion_formula"],
            "conclusion_nl": r["conclusion_nl"],
            "id": r.get("id", ""),
        }
        for r in rows
    ]
    return Dataset.from_list(records)

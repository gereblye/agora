"""Load rl/config.json — the single source of truth shared with the TS reward server."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

RL_ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = RL_ROOT / "config.json"


@lru_cache(maxsize=1)
def load_config() -> dict[str, Any]:
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def resolve_path(p: str) -> Path:
    """Paths in config.json are written relative to the repo root (parent of rl/)."""
    path = Path(p)
    return path if path.is_absolute() else (RL_ROOT.parent / path)

"""The GRPO reward function: score completions via the TS resolution server.

`ResolutionReward` is a callable with the signature TRL's GRPOTrainer expects
(`completions`, plus dataset columns as keyword lists). For each completion it
parses out the premise formulas, batches them with their conclusion formula to
the reward server (rl/reward_server/server.ts), and returns the scalar rewards
the server computed from the proof graph.

`reward_server()` is a context manager that launches that server with tsx and
waits for it to come up, so training is a single command.
"""
from __future__ import annotations

import contextlib
import subprocess
import time
from pathlib import Path
from typing import Any, Iterator

import requests

from .config import RL_ROOT, load_config
from .prompts import parse_premises


class ResolutionReward:
    def __init__(self, url: str | None = None, log: bool = True):
        cfg = load_config()
        self.url = url or cfg["server"]["url"]
        self.batch_url = self.url.rsplit("/", 1)[0] + "/score/batch"
        self.log = log
        self._step = 0

    def __call__(
        self,
        completions: list[str],
        conclusion_formula: list[str] | None = None,
        **kwargs: Any,
    ) -> list[float]:
        n = len(completions)
        formulas = conclusion_formula or [""] * n

        items = [
            {"conclusionFormula": formulas[i], "premiseFormulas": parse_premises(completions[i])}
            for i in range(n)
        ]

        resp = requests.post(self.batch_url, json={"items": items}, timeout=60)
        resp.raise_for_status()
        results = resp.json()["results"]
        rewards = [float(r["reward"]) for r in results]

        if self.log:
            self._step += 1
            valid = sum(1 for r in results if r["metrics"]["valid"])
            avg = sum(rewards) / len(rewards) if rewards else 0.0
            print(f"[reward] step {self._step}: avg={avg:+.3f} valid={valid}/{n}")

        return rewards


@contextlib.contextmanager
def reward_server(wait_s: float = 30.0) -> Iterator[str]:
    """Spawn the TS reward server for the duration of training."""
    cfg = load_config()
    url = cfg["server"]["url"]
    health = url.rsplit("/", 1)[0] + "/health"
    server_ts = RL_ROOT / "reward_server" / "server.ts"

    proc = subprocess.Popen(
        ["npx", "tsx", str(server_ts)],
        cwd=str(RL_ROOT.parent),
    )
    try:
        deadline = time.time() + wait_s
        while time.time() < deadline:
            if proc.poll() is not None:
                raise RuntimeError("reward server exited during startup")
            try:
                if requests.get(health, timeout=1).ok:
                    break
            except requests.RequestException:
                time.sleep(0.5)
        else:
            raise TimeoutError(f"reward server did not become healthy at {health}")
        yield url
    finally:
        proc.terminate()
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.wait(timeout=5)

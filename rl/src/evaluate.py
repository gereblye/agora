"""Compare the baseline SmolLM2 against the GRPO fine-tuned adapter on the
formalization-based (resolution-graph) reward.

This is the eval counterpart to `train_grpo.py`. For each conclusion in the
dataset we build the *same* few-shot prompt training uses (`prompts.build_prompt`),
sample K completions from each model, parse out the premise formulas, and score
them with the *exact* reward server that produced the RL signal
(`rl/reward_server`: resolution prover → proof-graph metrics → scalar). So
"performance" here is the very number the policy was optimized against — not a
proxy — which is what makes baseline-vs-fine-tuned a fair, in-distribution
comparison.

What's compared (per model, over conclusions × samples):
  - mean reward                    the formalization-based metric itself
  - valid rate                     share of completions whose premises *prove* the
                                   conclusion in the resolution engine
  - parse rate                     share that are well-formed in the grammar
  - solve rate (best-of-K)         share of conclusions solved by >=1 sample
  - mean best reward (best-of-K)   average of each conclusion's top sample
  - proof-graph shape              mean distinct premises / resolvent clauses

Run (launches the reward server automatically; needs the Python deps + Node):
    python -m rl.src.evaluate
    python -m rl.src.evaluate --num-samples 8                 # richer estimate
    python -m rl.src.evaluate --greedy                        # deterministic, K=1
    python -m rl.src.evaluate --adapter rl/outputs/checkpoint-500
    python -m rl.src.evaluate --dataset rl/data/conclusions.db.jsonl --limit 10

The default adapter is the final one saved by training (`rl/outputs`). Point
`--adapter` at any checkpoint dir to chart progress across the run.
"""
from __future__ import annotations

import argparse
import json
import statistics
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import requests

from .config import load_config, resolve_path
from .prompts import build_prompt, parse_premises
from .reward import reward_server


def load_rows(path: str | Path | None = None) -> list[dict]:
    """Read the conclusions dataset (one JSON object per line). Kept local so the
    eval path doesn't pull the training-only `datasets` dependency."""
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


# --------------------------------------------------------------------------- #
# Model loading + generation
# --------------------------------------------------------------------------- #

def _pick_device_dtype(requested: str) -> tuple[str, "Any"]:
    """Resolve the compute device and a sensible dtype for it."""
    import torch

    if requested != "auto":
        device = requested
    elif torch.cuda.is_available():
        device = "cuda"
    elif getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        device = "mps"
    else:
        device = "cpu"

    if device == "cuda":
        dtype = torch.bfloat16
    elif device == "mps":
        dtype = torch.float16  # bf16 support on MPS is spotty; fp16 is safe
    else:
        dtype = torch.float32
    return device, dtype


def _is_full_model_dir(path: "Path") -> bool:
    """A full fine-tuned dir has a model config + weights but no adapter_config.json
    (that's what use_peft=false saves). Distinguishes it from a LoRA adapter dir."""
    if (path / "adapter_config.json").exists():
        return False
    has_weights = any(
        (path / n).exists()
        for n in ("model.safetensors", "model.safetensors.index.json", "pytorch_model.bin")
    )
    return (path / "config.json").exists() and has_weights


def _load_model(model_id: str, adapter: str | None, device: str, dtype: "Any"):
    """Load the fine-tuned model for eval. `adapter` is the trained-output dir;
    it may hold either a LoRA adapter (use_peft=true) or a full fine-tuned model
    (use_peft=false). We detect which and load accordingly — exactly what the app
    would serve. With no `adapter`, this returns the untouched base model."""
    from transformers import AutoModelForCausalLM, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(model_id)
    # Decoder-only batched generation needs left padding and a pad token.
    tokenizer.padding_side = "left"
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token

    if adapter:
        tuned_path = resolve_path(adapter)
        if _is_full_model_dir(tuned_path):
            # Full fine-tune: the dir IS the model — load it instead of the base.
            model = AutoModelForCausalLM.from_pretrained(str(tuned_path), torch_dtype=dtype)
        elif (tuned_path / "adapter_config.json").exists():
            from peft import PeftModel

            model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype=dtype)
            model = PeftModel.from_pretrained(model, str(tuned_path))
        else:
            raise FileNotFoundError(
                f"{tuned_path} is neither a LoRA adapter (adapter_config.json) nor a full "
                "model dir (config.json + weights) — is it a trained-output dir? "
                "(run training, or pass --adapter <checkpoint dir>)"
            )
    else:
        model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype=dtype)

    model.to(device)
    model.eval()
    return model, tokenizer


def _generate(
    model,
    tokenizer,
    prompts: list[str],
    *,
    num_samples: int,
    max_new_tokens: int,
    do_sample: bool,
    temperature: float,
    top_p: float,
    batch_size: int,
    device: str,
) -> list[list[str]]:
    """Generate `num_samples` completions per prompt. Returns, per prompt, the
    list of decoded completion strings (just the new tokens, prompt stripped)."""
    import torch

    out: list[list[str]] = []
    gen_kwargs: dict[str, Any] = dict(
        max_new_tokens=max_new_tokens,
        num_return_sequences=num_samples,
        do_sample=do_sample,
        pad_token_id=tokenizer.pad_token_id,
    )
    if do_sample:
        gen_kwargs.update(temperature=temperature, top_p=top_p)

    for start in range(0, len(prompts), batch_size):
        batch = prompts[start : start + batch_size]
        enc = tokenizer(batch, return_tensors="pt", padding=True).to(device)
        with torch.no_grad():
            seqs = model.generate(**enc, **gen_kwargs)
        # With left padding every row shares the same (padded) prompt length, so
        # the completion is everything past it. Rows are ordered prompt-major:
        # [p0s0, p0s1, ..., p1s0, ...] -> regroup into num_samples per prompt.
        new_tokens = seqs[:, enc["input_ids"].shape[1] :]
        decoded = tokenizer.batch_decode(new_tokens, skip_special_tokens=True)
        for i in range(len(batch)):
            out.append(decoded[i * num_samples : (i + 1) * num_samples])
    return out


# --------------------------------------------------------------------------- #
# Scoring (the formalization-based metric) + aggregation
# --------------------------------------------------------------------------- #

def _score_batch(batch_url: str, items: list[dict]) -> list[dict]:
    """Score a flat list of {conclusionFormula, premiseFormulas} via the reward
    server, the same proof-graph scoring used in training."""
    resp = requests.post(batch_url, json={"items": items}, timeout=120)
    resp.raise_for_status()
    return resp.json()["results"]


@dataclass
class Summary:
    model: str
    n_conclusions: int
    n_samples_total: int
    mean_reward: float
    valid_rate: float
    parse_rate: float
    solve_rate: float  # best-of-K: conclusions with >=1 valid sample
    mean_best_reward: float  # best-of-K reward, averaged over conclusions
    mean_distinct_premises: float  # over all samples
    mean_resolvent_clauses: float  # over valid samples only (0 otherwise)
    records: list[dict] = field(default_factory=list)


def _evaluate_model(
    label: str,
    model_id: str,
    adapter: str | None,
    rows: list[dict],
    batch_url: str,
    *,
    num_samples: int,
    max_new_tokens: int,
    do_sample: bool,
    temperature: float,
    top_p: float,
    batch_size: int,
    device_req: str,
    seed: int,
) -> Summary:
    import torch

    device, dtype = _pick_device_dtype(device_req)
    print(f"\n[eval] loading {label}: {model_id}" + (f" + adapter {adapter}" if adapter else ""))
    print(f"[eval]   device={device} dtype={str(dtype).replace('torch.', '')}")
    model, tokenizer = _load_model(model_id, adapter, device, dtype)

    torch.manual_seed(seed)
    prompts = [build_prompt(r["conclusion_nl"], r["conclusion_formula"]) for r in rows]
    print(f"[eval]   generating {num_samples} sample(s) × {len(prompts)} conclusions…")
    completions = _generate(
        model,
        tokenizer,
        prompts,
        num_samples=num_samples,
        max_new_tokens=max_new_tokens,
        do_sample=do_sample,
        temperature=temperature,
        top_p=top_p,
        batch_size=batch_size,
        device=device,
    )

    # Free the model before the next one loads (two 1.7B models rarely co-fit).
    del model
    if device == "cuda":
        torch.cuda.empty_cache()

    # Flatten (conclusion × sample) -> score in one call -> regroup.
    items: list[dict] = []
    for r, samples in zip(rows, completions):
        for c in samples:
            items.append(
                {"conclusionFormula": r["conclusion_formula"], "premiseFormulas": parse_premises(c)}
            )
    results = _score_batch(batch_url, items)

    records: list[dict] = []
    k = 0
    for r, samples in zip(rows, completions):
        sample_recs = []
        for c in samples:
            res = results[k]
            k += 1
            m = res["metrics"]
            sample_recs.append(
                {
                    "completion": c,
                    "premises": parse_premises(c),
                    "reward": float(res["reward"]),
                    "valid": bool(m["valid"]),
                    "parseOk": bool(m["parseOk"]),
                    "distinctPremises": int(m["distinctPremises"]),
                    "resolventClauses": int(m["resolventClauses"]),
                    "logic": m["logic"],
                }
            )
        records.append(
            {
                "id": r.get("id", ""),
                "conclusion_nl": r["conclusion_nl"],
                "conclusion_formula": r["conclusion_formula"],
                "samples": sample_recs,
            }
        )

    return _summarize(label, records)


def _summarize(label: str, records: list[dict]) -> Summary:
    all_samples = [s for rec in records for s in rec["samples"]]
    rewards = [s["reward"] for s in all_samples]
    valid_resolvents = [s["resolventClauses"] for s in all_samples if s["valid"]]

    best_rewards = [max(s["reward"] for s in rec["samples"]) for rec in records]
    solved = [any(s["valid"] for s in rec["samples"]) for rec in records]

    mean = lambda xs: statistics.fmean(xs) if xs else 0.0
    return Summary(
        model=label,
        n_conclusions=len(records),
        n_samples_total=len(all_samples),
        mean_reward=mean(rewards),
        valid_rate=mean([1.0 if s["valid"] else 0.0 for s in all_samples]),
        parse_rate=mean([1.0 if s["parseOk"] else 0.0 for s in all_samples]),
        solve_rate=mean([1.0 if s else 0.0 for s in solved]),
        mean_best_reward=mean(best_rewards),
        mean_distinct_premises=mean([s["distinctPremises"] for s in all_samples]),
        mean_resolvent_clauses=mean(valid_resolvents),
        records=records,
    )


# --------------------------------------------------------------------------- #
# Reporting
# --------------------------------------------------------------------------- #

_ROWS = [
    ("mean reward", "mean_reward", "{:+.3f}", "higher"),
    ("valid rate", "valid_rate", "{:.1%}", "higher"),
    ("parse rate", "parse_rate", "{:.1%}", "higher"),
    ("solve rate (best-of-K)", "solve_rate", "{:.1%}", "higher"),
    ("mean best reward", "mean_best_reward", "{:+.3f}", "higher"),
    ("mean distinct premises", "mean_distinct_premises", "{:.2f}", "higher"),
    ("mean resolvent clauses", "mean_resolvent_clauses", "{:.2f}", "lower"),
]


def _print_comparison(base: Summary, ft: Summary) -> None:
    print("\n" + "=" * 72)
    print("  Baseline vs. fine-tuned — formalization-based (resolution-graph) metric")
    print("=" * 72)
    print(
        f"  {base.n_conclusions} conclusions × {base.n_samples_total // max(base.n_conclusions, 1)} "
        f"sample(s) = {base.n_samples_total} completions per model\n"
    )
    header = f"  {'metric':<26}{'baseline':>12}{'fine-tuned':>14}{'Δ':>12}"
    print(header)
    print("  " + "-" * (len(header) - 2))
    for name, attr, fmt, better in _ROWS:
        b = getattr(base, attr)
        f = getattr(ft, attr)
        delta = f - b
        # Mark whether the change went the desired way for this metric.
        improved = (delta > 0) if better == "higher" else (delta < 0)
        mark = "" if abs(delta) < 1e-9 else ("  ↑" if improved else "  ↓")
        dfmt = ("{:+.3f}" if "f" in fmt and "%" not in fmt else ("{:+.1%}" if "%" in fmt else "{:+.2f}"))
        print(f"  {name:<26}{fmt.format(b):>12}{fmt.format(f):>14}{dfmt.format(delta):>12}{mark}")
    print("=" * 72)

    dr = ft.mean_reward - base.mean_reward
    verdict = "improved" if dr > 0 else ("regressed" if dr < 0 else "unchanged")
    print(
        f"\n  Fine-tuning {verdict} the mean reward by {dr:+.3f} "
        f"({base.mean_reward:+.3f} → {ft.mean_reward:+.3f}).\n"
    )


def _print_per_conclusion(base: Summary, ft: Summary) -> None:
    print("  Per-conclusion mean reward (baseline → fine-tuned):")
    ft_by_id = {r["id"]: r for r in ft.records}
    for rb in base.records:
        rf = ft_by_id.get(rb["id"], {"samples": []})
        mb = statistics.fmean([s["reward"] for s in rb["samples"]]) if rb["samples"] else 0.0
        mf = statistics.fmean([s["reward"] for s in rf["samples"]]) if rf["samples"] else 0.0
        vb = sum(s["valid"] for s in rb["samples"])
        vf = sum(s["valid"] for s in rf["samples"])
        n = len(rb["samples"])
        print(
            f"    {rb['conclusion_nl'][:40]:<42} {mb:+.3f} → {mf:+.3f}"
            f"   valid {vb}/{n} → {vf}/{n}"
        )
    print()


# --------------------------------------------------------------------------- #
# Entry point
# --------------------------------------------------------------------------- #

def _parse_args() -> argparse.Namespace:
    cfg = load_config()
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--model-id", default=cfg["model"]["id"], help="base model id (default: config)")
    p.add_argument("--adapter", default=cfg["training"]["output_dir"], help="fine-tuned adapter dir")
    p.add_argument("--dataset", default=None, help="conclusions .jsonl (default: config dataset)")
    p.add_argument("--limit", type=int, default=0, help="evaluate only the first N conclusions")
    p.add_argument("--num-samples", type=int, default=8, help="completions sampled per conclusion")
    p.add_argument("--greedy", action="store_true", help="deterministic decoding (forces K=1)")
    p.add_argument("--temperature", type=float, default=float(cfg["training"]["temperature"]))
    p.add_argument("--top-p", type=float, default=float(cfg["training"]["top_p"]))
    p.add_argument("--max-new-tokens", type=int, default=int(cfg["model"]["max_completion_tokens"]))
    p.add_argument("--batch-size", type=int, default=8, help="prompts per generation batch")
    p.add_argument("--device", default="auto", choices=["auto", "cuda", "mps", "cpu"])
    p.add_argument("--seed", type=int, default=int(cfg["training"].get("seed", 0)))
    p.add_argument("--out", default="rl/outputs/eval_report.json", help="where to write the JSON report")
    p.add_argument("--per-conclusion", action="store_true", help="also print a per-conclusion table")
    return p.parse_args()


def main() -> None:
    args = _parse_args()

    rows = load_rows(args.dataset)
    if args.limit > 0:
        rows = rows[: args.limit]

    do_sample = not args.greedy
    num_samples = 1 if args.greedy else args.num_samples

    gen = dict(
        num_samples=num_samples,
        max_new_tokens=args.max_new_tokens,
        do_sample=do_sample,
        temperature=args.temperature,
        top_p=args.top_p,
        batch_size=args.batch_size,
        device_req=args.device,
        seed=args.seed,
    )

    # One reward server for the whole comparison — identical scoring for both models.
    with reward_server() as url:
        batch_url = url.rsplit("/", 1)[0] + "/score/batch"
        base = _evaluate_model("baseline", args.model_id, None, rows, batch_url, **gen)
        ft = _evaluate_model("fine-tuned", args.model_id, args.adapter, rows, batch_url, **gen)

    _print_comparison(base, ft)
    if args.per_conclusion:
        _print_per_conclusion(base, ft)

    # Persist the full run (summaries + every completion) for later inspection.
    out_path = resolve_path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    report = {
        "config": {
            "model_id": args.model_id,
            "adapter": args.adapter,
            "dataset": args.dataset or load_config()["dataset"]["path"],
            "num_samples": num_samples,
            "greedy": args.greedy,
            "temperature": args.temperature,
            "top_p": args.top_p,
            "max_new_tokens": args.max_new_tokens,
            "seed": args.seed,
        },
        "summaries": {
            label: {k: v for k, v in s.__dict__.items() if k != "records"}
            for label, s in (("baseline", base), ("fine_tuned", ft))
        },
        "records": {"baseline": base.records, "fine_tuned": ft.records},
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(f"  Full report (both models, all completions) → {out_path}")


if __name__ == "__main__":
    main()

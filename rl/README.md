# RL framework — SmolLM2 with resolution-graph rewards

Reinforcement-learning fine-tuning for the SmolLM2 argument model, where the
reward comes from Agora's own **formalized resolution graph**: the model proposes
the premises of an argument, we run the in-house resolution prover
(`src/lib/logic`), and we score the resulting proof.

> **Scoring is a placeholder.** The two signals below are wired up so the loop
> runs end-to-end, but the reward function (`reward_server/scoring.ts`) is the one
> piece meant to be refined together later. Everything else is plumbing around it.

## The idea

```
conclusion ──▶ SmolLM2 (policy) ──▶ premises (as formulas)
                                          │
                                          ▼
                             resolution prover (verifyEntails)
                                          │
                                          ▼
                        proof graph ──▶ scoring.ts ──▶ reward ──▶ GRPO update
```

The policy's job mirrors the product's argument recommender
(`src/lib/logic/argument.ts`), with one deliberate change: **the model emits
_formalized_ premises** (in the mini-grammar the engines parse), not plain
English. That keeps the reward self-contained and deterministic — the reward
server runs resolution directly on the model's output, with no second LLM
formalizer inside the RL loop. (If we later want the policy to stay in natural
language, we swap `prompts.py` + the formalize step; the scoring side is
unchanged.)

### Reward signals (current placeholder)

Guardrails first — unparsable output, no premises, or an argument that doesn't
actually entail the conclusion all earn a penalty. For a **valid** argument:

- **Fewer clauses at the end → higher reward.** We subtract a cost per
  *resolvent* clause in the proof DAG: a crisp, short refutation beats a long,
  roundabout one.
- **More deduplicated starting statements → higher reward.** We reward the count
  of *distinct* premises (dedup done in `graph.ts`), so marshalling several real
  premises beats leaning on one, and repeating a premise earns nothing.

Weights live in [`config.json`](./config.json) under `reward`.

## Layout

| Path | What it is |
|---|---|
| `config.json` | Single source of truth (model, training, reward weights). Read by both sides. |
| `reward_server/graph.ts` | Runs the prover, extracts proof-graph metrics from the model's premises. |
| `reward_server/scoring.ts` | **The reward function.** Metrics → scalar. The part we refine later. |
| `reward_server/server.ts` | Tiny HTTP server exposing `/score` and `/score/batch`. |
| `reward_server/smoke.ts` | No-HTTP sanity check of the reward pipeline. |
| `src/prompts.py` | Prompt construction + completion parsing (premise extraction). |
| `src/dataset.py` | Loads `data/conclusions.jsonl` into GRPO prompts. |
| `src/reward.py` | GRPO reward fn (calls the server) + server lifecycle manager. |
| `src/train_grpo.py` | TRL `GRPOTrainer` entry point. |
| `data/conclusions.jsonl` | Seed conclusions (NL + formula). Grow from the DB. |
| `export_dataset.ts` | Export formalized statements from the live DB into that JSONL shape. |

The reward server reuses `src/lib/logic/{formula,resolution,resolutionFol,notation}`
directly — the same code that proves and diagrams arguments in the app, so the
reward never drifts from what the product considers valid.

## Run it

```bash
# 1. TS side (no new deps — uses the repo's tsx):
npm run rl:reward:smoke        # sanity-check scoring, no server/model
npm run rl:reward              # start the reward server (training also auto-starts it)
npm run rl:export              # grow the dataset from the DB -> data/conclusions.db.jsonl

# 2. Python side:
python3 -m venv rl/.venv && source rl/.venv/bin/activate
pip install -r rl/requirements.txt
python -m rl.src.train_grpo    # launches the reward server, then GRPO-trains
python -m rl.src.evaluate      # baseline vs. fine-tuned on the reward metric
```

### LoRA adapter vs. full fine-tune

By default training produces a **LoRA adapter** (`use_peft: true`). To post-train
the **actual model weights** instead, set `use_peft: false` in
[`config.json`](./config.json). The trainer then tunes every parameter and
`outputs/` holds a complete standalone model (not `adapter_model.safetensors`);
`evaluate.py` auto-detects which kind `outputs/` is and loads it accordingly.

Full fine-tuning is far heavier than LoRA — budget ~30GB+ VRAM for the 1.7B model
in bf16 with AdamW, i.e. an A100/H100-class card. The `training.full_finetune`
block in `config.json` applies only on this path: it drops the LR to a full-FT
scale (`1e-6`) and turns on gradient checkpointing. Also consider lowering
`per_device_train_batch_size` (leaning on `gradient_accumulation_steps`), or
DeepSpeed ZeRO-3 / FSDP for multi-GPU.

## Evaluate (baseline vs. fine-tuned)

`src/evaluate.py` scores the **base** SmolLM2 against the **fine-tuned** model
(`outputs/` — LoRA adapter or full fine-tune, auto-detected) using the *same*
formalization-based reward the policy was trained on:
it builds the training prompt for each conclusion, samples K completions from each
model, runs the premises through the resolution reward server, and compares mean
reward, valid/parse rate, best-of-K solve rate, and proof-graph shape. It launches
the reward server itself, so it's one command.

```bash
python -m rl.src.evaluate                         # K=8 samples/conclusion, config dataset
python -m rl.src.evaluate --greedy --per-conclusion
python -m rl.src.evaluate --adapter rl/outputs/checkpoint-500   # chart a checkpoint
python -m rl.src.evaluate --dataset rl/data/conclusions.db.jsonl --limit 10
```

The full run (both models, every completion + metrics) is written to
`outputs/eval_report.json` for later inspection.

Why GRPO: the reward is a cheap deterministic function of the model's own output,
so no learned reward model or value head is needed — GRPO samples a group of
completions per conclusion and advantages each against the group mean.

## Tuning the score (the later conversation)

Edit `reward_server/scoring.ts` and/or the `reward` weights in `config.json`, then
re-run `npm run rl:reward:smoke` to see the effect on the example arguments. More
proof-graph metrics are already surfaced in `graph.ts` (`inputClausesUsed`,
`proofNodes`, propositional vs. first-order) if we want richer shaping.

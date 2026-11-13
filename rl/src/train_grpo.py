"""GRPO fine-tuning of SmolLM2 with resolution-graph rewards.

GRPO (Group Relative Policy Optimization) fits this problem well: the reward is a
cheap, deterministic function of the model's own output (its argument's proof
graph), so we don't need a learned reward model or a value head — GRPO samples a
group of completions per prompt and advantages each against the group mean.

Run (launches the reward server automatically):
    python -m rl.src.train_grpo

Prereqs: pip install -r rl/requirements.txt, and Node available for `npx tsx`
(the reward server). Config lives in rl/config.json.
"""
from __future__ import annotations

from trl import GRPOConfig, GRPOTrainer

from .config import load_config, resolve_path
from .dataset import build_dataset
from .reward import ResolutionReward, reward_server


def build_trainer(reward_url: str) -> GRPOTrainer:
    cfg = load_config()
    m, t = cfg["model"], cfg["training"]

    use_peft = bool(t.get("use_peft"))
    # Full fine-tuning (use_peft off) tunes every weight, so it wants its own
    # overrides — a gentler LR and gradient checkpointing to fit. They live in
    # training.full_finetune and apply only on the full-FT path; a LoRA run
    # ignores them entirely, so one config.json drives both.
    ft = t.get("full_finetune", {}) if not use_peft else {}
    ft_lr = ft.get("learning_rate")
    learning_rate = float(ft_lr) if ft_lr is not None else float(t["learning_rate"])
    gradient_checkpointing = bool(ft.get("gradient_checkpointing", False))

    args = GRPOConfig(
        output_dir=str(resolve_path(t["output_dir"])),
        learning_rate=learning_rate,
        gradient_checkpointing=gradient_checkpointing,
        # Non-reentrant checkpointing is required for it to cooperate with the
        # generation/grad path; harmless when checkpointing is off.
        gradient_checkpointing_kwargs={"use_reentrant": False},
        per_device_train_batch_size=int(t["per_device_train_batch_size"]),
        gradient_accumulation_steps=int(t["gradient_accumulation_steps"]),
        num_generations=int(t["num_generations"]),
        num_train_epochs=float(t["num_train_epochs"]),
        # max_steps > 0 overrides num_train_epochs — the precise "run for N steps" lever.
        max_steps=int(t.get("max_steps", -1)),
        temperature=float(t["temperature"]),
        top_p=float(t["top_p"]),
        beta=float(t["beta"]),
        max_completion_length=int(m["max_completion_tokens"]),
        logging_steps=int(t["logging_steps"]),
        save_steps=int(t["save_steps"]),
        bf16=bool(t.get("bf16", False)),
        seed=int(t.get("seed", 0)),
        report_to=["none"],
    )

    peft_config = None
    if use_peft:
        from peft import LoraConfig

        peft_config = LoraConfig(
            r=int(t["lora_r"]),
            lora_alpha=int(t["lora_alpha"]),
            lora_dropout=float(t["lora_dropout"]),
            target_modules="all-linear",
            task_type="CAUSAL_LM",
        )

    return GRPOTrainer(
        model=m["id"],
        reward_funcs=ResolutionReward(url=reward_url),
        args=args,
        train_dataset=build_dataset(),
        peft_config=peft_config,
    )


def main() -> None:
    cfg = load_config()
    with reward_server() as url:
        trainer = build_trainer(url)
        trainer.train()
        trainer.save_model(str(resolve_path(cfg["training"]["output_dir"])))
        print("[train] done; adapter/model saved to", resolve_path(cfg["training"]["output_dir"]))


if __name__ == "__main__":
    main()

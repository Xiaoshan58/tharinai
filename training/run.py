"""Validate, fine-tune, evaluate and atomically publish a reviewed model."""

import argparse
import hashlib
import json
import math
import os
import sys
from pathlib import Path
from urllib.parse import quote, quote_plus

from training.data import check_revision, download_and_prepare, load_benchmark


def parser():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--validate-only", action="store_true")
    p.add_argument("--dataset", default="Xiaoshan2588/tharinai-khmer-datasets")
    p.add_argument("--dataset-revision", required=True)
    p.add_argument("--reviewed-dataset-revision", required=True)
    p.add_argument("--dataset-config", default="")
    p.add_argument("--dataset-split", default="train")
    p.add_argument("--text-column", required=True)
    p.add_argument("--benchmark", required=True)
    p.add_argument("--model", default="Qwen/Qwen2.5-0.5B")
    p.add_argument("--model-revision", required=True)
    p.add_argument("--output-dir", required=True)
    p.add_argument("--report-dir", default="")
    p.add_argument("--hub-repo", required=True)
    p.add_argument("--min-accuracy", type=float, required=True)
    p.add_argument("--min-chars", type=int, default=20)
    p.add_argument("--max-documents", type=int, default=10000)
    p.add_argument("--eval-fraction", type=float, default=0.1)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--max-length", type=int, default=256)
    p.add_argument("--max-steps", type=int, default=100)
    p.add_argument("--batch-size", type=int, default=1)
    p.add_argument("--gradient-accumulation", type=int, default=8)
    p.add_argument("--learning-rate", type=float, default=2e-5)
    p.add_argument("--save-steps", type=int, default=25)
    p.add_argument("--allow-cpu", action="store_true")
    return p


def validate_args(args):
    check_revision(args.dataset_revision, "Dataset revision")
    check_revision(args.model_revision, "Model revision")
    if args.dataset_revision != args.reviewed_dataset_revision:
        raise ValueError("A human-reviewed dataset revision matching --dataset-revision is required")
    if not math.isfinite(args.min_accuracy) or not 0 < args.min_accuracy <= 1:
        raise ValueError("min_accuracy must be greater than 0 and at most 1")
    if min(args.max_steps, args.batch_size, args.gradient_accumulation, args.save_steps, args.max_documents) < 1:
        raise ValueError("Training step and batch parameters must be positive")
    if args.max_length < 16 or not math.isfinite(args.learning_rate) or args.learning_rate <= 0:
        raise ValueError("max_length must be at least 16 and learning_rate must be positive")
    if len(args.hub_repo.split("/")) != 2 or any(not part for part in args.hub_repo.split("/")):
        raise ValueError("hub_repo must be an owner/name repository ID")
    if not os.environ.get("HF_TOKEN"):
        raise ValueError("HF_TOKEN must be set in the environment")


def prepare_tokenizer(args):
    from transformers import AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(
        args.model, revision=args.model_revision, token=True, trust_remote_code=False,
    )
    if tokenizer.eos_token_id is None:
        raise ValueError("The selected causal model tokenizer has no EOS token")
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    sample = tokenizer("ភាសាខ្មែរ", add_special_tokens=False)["input_ids"]
    if not sample or all(token == tokenizer.unk_token_id for token in sample):
        raise ValueError("The selected tokenizer cannot encode the Khmer validation sample")
    if args.max_length > tokenizer.model_max_length:
        raise ValueError("max_length exceeds the tokenizer model limit")
    return tokenizer


def validate_benchmark_tokenization(tokenizer, questions, max_length):
    for question in questions:
        if not tokenizer(question["prompt"] + "\n", add_special_tokens=False)["input_ids"]:
            raise ValueError("Benchmark prompt tokenized to an empty sequence")
        for option in question["options"]:
            ids = tokenizer(option, add_special_tokens=False)["input_ids"]
            if not ids or len(ids) >= max_length:
                raise ValueError("A benchmark option is empty or too long for max_length")


def tokenize_documents(documents, tokenizer, max_length):
    from datasets import Dataset

    def encode(batch):
        encoded = tokenizer(batch["text"], truncation=True, max_length=max_length - 1, add_special_tokens=False)
        return {"input_ids": [ids + [tokenizer.eos_token_id] for ids in encoded["input_ids"]]}

    return Dataset.from_dict({"text": documents}).map(
        encode, batched=True, remove_columns=["text"], desc="Tokenizing",
    )


def score_benchmark(model, tokenizer, questions, max_length):
    import torch

    model.eval()
    correct = 0
    with torch.inference_mode():
        for question in questions:
            prompt_ids = tokenizer(question["prompt"] + "\n", add_special_tokens=False)["input_ids"]
            if not prompt_ids:
                raise ValueError("Benchmark prompt tokenized to an empty sequence")
            scores = []
            for option in question["options"]:
                option_ids = tokenizer(option, add_special_tokens=False)["input_ids"]
                if not option_ids or len(option_ids) >= max_length:
                    raise ValueError("A benchmark option is empty or too long for max_length")
                context = prompt_ids[-(max_length - len(option_ids)):]
                input_ids = torch.tensor([context + option_ids], device=model.device)
                logits = model(input_ids=input_ids).logits[0]
                start = len(context) - 1
                log_probs = torch.log_softmax(logits[start:start + len(option_ids)].float(), dim=-1)
                targets = torch.tensor(option_ids, device=model.device).unsqueeze(1)
                score = log_probs.gather(1, targets).mean().item()
                if not math.isfinite(score):
                    raise RuntimeError("Benchmark produced a non-finite score")
                scores.append(score)
            correct += int(max(range(len(scores)), key=scores.__getitem__) == question["answer"])
    return correct / len(questions)


def write_json(path, obj):
    path.write_text(json.dumps(obj, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")


def run(args):
    validate_args(args)
    questions, benchmark_hash = load_benchmark(args.benchmark)
    train_text, eval_text = download_and_prepare(args)
    tokenizer = prepare_tokenizer(args)
    validate_benchmark_tokenization(tokenizer, questions, args.max_length)
    print(f"Validated {len(train_text)} training and {len(eval_text)} held-out documents; "
          f"{len(questions)} benchmark questions.", flush=True)
    if args.validate_only:
        return

    import torch
    from huggingface_hub import CommitOperationAdd, HfApi
    from transformers import AutoModelForCausalLM, Trainer, TrainerCallback, TrainingArguments, set_seed
    from transformers.trainer_callback import TrainerState
    from transformers.trainer_utils import get_last_checkpoint

    if not torch.cuda.is_available() and not args.allow_cpu:
        raise RuntimeError("CUDA GPU unavailable; use --allow-cpu only for an intentional local CPU run")
    output = Path(args.output_dir)
    output.mkdir(parents=True, exist_ok=True)
    report_dir = Path(args.report_dir) if args.report_dir else output
    report_dir.mkdir(parents=True, exist_ok=True)
    identity = {key: value for key, value in vars(args).items()
                if key not in {"validate_only", "output_dir", "report_dir", "benchmark", "allow_cpu"}}
    identity["benchmark_sha256"] = benchmark_hash
    identity["pipeline_sha256"] = hashlib.sha256(
        b"".join((Path(__file__).parent / name).read_bytes()
                 for name in ("run.py", "data.py", "requirements.txt"))
    ).hexdigest()
    identity_path = output / "run-config.json"
    if identity_path.exists():
        if json.loads(identity_path.read_text(encoding="utf-8")) != identity:
            raise ValueError("Output directory belongs to a different configuration; choose a new directory")
    elif any(output.iterdir()):
        raise ValueError("Output directory is not empty and has no run configuration")
    else:
        write_json(identity_path, identity)

    set_seed(args.seed)
    checkpoint_dir = output / "checkpoints"
    checkpoint = get_last_checkpoint(str(checkpoint_dir)) if checkpoint_dir.exists() else None
    checkpoint_state = None
    if checkpoint:
        checkpoint_state = TrainerState.load_from_json(str(Path(checkpoint) / "trainer_state.json"))
        if checkpoint_state.global_step > args.max_steps:
            raise ValueError("Checkpoint exceeds the configured number of steps")
    completed = checkpoint_state is not None and checkpoint_state.global_step == args.max_steps
    if completed:
        model = AutoModelForCausalLM.from_pretrained(checkpoint, local_files_only=True, use_safetensors=True)
    else:
        model = AutoModelForCausalLM.from_pretrained(
            args.model, revision=args.model_revision, token=True,
            trust_remote_code=False, use_safetensors=True,
        )
    if len(tokenizer) > model.get_input_embeddings().num_embeddings:
        raise ValueError("Tokenizer vocabulary exceeds the model embedding size")
    model.config.pad_token_id = tokenizer.pad_token_id
    model.config.use_cache = False
    train_dataset = tokenize_documents(train_text, tokenizer, args.max_length)
    eval_dataset = tokenize_documents(eval_text, tokenizer, args.max_length)

    def collate(examples):
        batch = tokenizer.pad(examples, padding=True, return_tensors="pt")
        batch["labels"] = batch["input_ids"].clone()
        batch["labels"][batch["attention_mask"] == 0] = -100
        return batch

    training_args = TrainingArguments(
        output_dir=str(output / "checkpoints"), max_steps=args.max_steps,
        per_device_train_batch_size=args.batch_size, per_device_eval_batch_size=args.batch_size,
        gradient_accumulation_steps=args.gradient_accumulation, learning_rate=args.learning_rate,
        save_strategy="steps", save_steps=args.save_steps, save_total_limit=2,
        eval_strategy="steps", eval_steps=args.save_steps, logging_strategy="steps", logging_steps=1,
        logging_dir=str(output / "logs"), report_to="none", seed=args.seed, data_seed=args.seed,
        gradient_checkpointing=True, fp16=torch.cuda.is_available(), use_cpu=not torch.cuda.is_available(),
        remove_unused_columns=False, save_safetensors=True,
    )
    class SaveLogs(TrainerCallback):
        def on_log(self, training_args, state, control, **kwargs):
            write_json(report_dir / "training-log.json", state.log_history)

    trainer = Trainer(model=model, args=training_args, train_dataset=train_dataset,
                      eval_dataset=eval_dataset, data_collator=collate, callbacks=[SaveLogs()])
    if completed:
        trainer.state = checkpoint_state
        completed_steps = checkpoint_state.global_step
    else:
        completed_steps = trainer.train(resume_from_checkpoint=checkpoint).global_step
    if completed_steps != args.max_steps:
        raise RuntimeError("Training ended before the configured number of steps")
    metrics = trainer.evaluate()
    loss = float(metrics["eval_loss"])
    if not math.isfinite(loss):
        raise RuntimeError("Evaluation loss is not finite")
    accuracy = score_benchmark(model, tokenizer, questions, args.max_length)
    report = {
        "status": "evaluated", "steps": completed_steps, "train_documents": len(train_text),
        "eval_documents": len(eval_text), "eval_loss": loss,
        "perplexity": math.exp(loss) if loss < 700 else None,
        "benchmark_questions": len(questions), "benchmark_accuracy": accuracy,
        "minimum_accuracy": args.min_accuracy, "dataset": args.dataset,
        "dataset_revision": args.dataset_revision, "model": args.model,
        "model_revision": args.model_revision, "benchmark_sha256": benchmark_hash,
    }
    write_json(report_dir / "evaluation.json", report)
    write_json(report_dir / "training-log.json", trainer.state.log_history)
    if accuracy < args.min_accuracy:
        raise RuntimeError("Benchmark accuracy is below the required publication threshold")

    final = output / "final"
    final.mkdir(exist_ok=True)
    model.config.use_cache = True
    trainer.save_model(str(final))
    tokenizer.save_pretrained(str(final))
    write_json(final / "evaluation.json", report)
    # Reload both artifacts before publishing; no intermediate checkpoint is uploaded.
    reloaded = AutoModelForCausalLM.from_pretrained(str(final), local_files_only=True, use_safetensors=True)
    del reloaded
    from transformers import AutoTokenizer
    AutoTokenizer.from_pretrained(str(final), local_files_only=True)
    api = HfApi(token=os.environ["HF_TOKEN"])
    api.create_repo(repo_id=args.hub_repo, repo_type="model", private=True, exist_ok=False)
    files = sorted(path for path in final.rglob("*") if path.is_file())
    operations = [CommitOperationAdd(path_in_repo=str(path.relative_to(final)), path_or_fileobj=str(path))
                  for path in files]
    commit = api.create_commit(repo_id=args.hub_repo, repo_type="model", operations=operations,
                               commit_message="Publish evaluated Khmer fine-tune")
    published_files = set(api.list_repo_files(args.hub_repo, repo_type="model", revision=commit.oid))
    if not {operation.path_in_repo for operation in operations} <= published_files:
        raise RuntimeError("Published commit is missing expected model files")
    report["status"] = "published"
    report["hub_repo"] = args.hub_repo
    report["hub_commit"] = commit.oid
    write_json(report_dir / "evaluation.json", report)
    print(f"Completed and published evaluated model to {args.hub_repo}", flush=True)


def main():
    os.environ["HF_DEBUG"] = "0"
    os.environ["HF_HUB_VERBOSITY"] = "warning"
    try:
        run(parser().parse_args())
    except Exception as exc:
        message = str(exc)
        token = os.environ.get("HF_TOKEN", "")
        if token:
            for value in {token, quote(token, safe=""), quote_plus(token)}:
                message = message.replace(value, "[REDACTED]")
        print(f"Training pipeline failed ({type(exc).__name__}): {message}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

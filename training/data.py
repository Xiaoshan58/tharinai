"""Dataset review gates, Khmer text cleaning, and benchmark validation."""

import hashlib
import json
import math
import re
import unicodedata
from pathlib import Path

KHMER = re.compile(r"[\u1780-\u17ff]")
COMMIT = re.compile(r"^[0-9a-f]{40}$")


def clean_text(value):
    if not isinstance(value, str):
        return ""
    value = unicodedata.normalize("NFC", value)
    value = "".join(
        char if char in "\n\t" or unicodedata.category(char) not in {"Cc", "Cs"} else " "
        for char in value
    )
    return re.sub(r"\s+", " ", value).strip()


def check_revision(revision, label):
    if not COMMIT.fullmatch(revision):
        raise ValueError(f"{label} must be a full lowercase 40-character commit SHA")


def load_benchmark(path):
    questions = []
    raw = Path(path).read_bytes()
    for line_no, line in enumerate(raw.decode("utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid benchmark JSON on line {line_no}") from exc
        if not isinstance(row, dict):
            raise ValueError(f"Benchmark line {line_no} must be an object")
        prompt = clean_text(row.get("prompt"))
        raw_options = row.get("options")
        answer = row.get("answer")
        if not prompt or not KHMER.search(prompt) or not isinstance(raw_options, list):
            raise ValueError(f"Benchmark line {line_no} needs a Khmer prompt and options")
        options = [clean_text(option) for option in raw_options]
        if len(options) < 2 or any(not option for option in options) or len(set(options)) != len(options):
            raise ValueError(f"Benchmark line {line_no} needs at least two distinct nonempty options")
        if type(answer) is not int or not 0 <= answer < len(options):
            raise ValueError(f"Benchmark line {line_no} has an invalid zero-based answer")
        questions.append({"prompt": prompt, "options": options, "answer": answer})
    if len(questions) < 10:
        raise ValueError("Benchmark must contain at least 10 reviewed questions")
    if len({q["prompt"] for q in questions}) != len(questions):
        raise ValueError("Benchmark prompts must be unique")
    return questions, hashlib.sha256(raw).hexdigest()


def prepare_records(values, min_chars=20, eval_fraction=0.1, seed=42):
    if min_chars < 1 or not 0 < eval_fraction < 1:
        raise ValueError("min_chars must be positive and eval_fraction must be between 0 and 1")
    unique = {}
    for value in values:
        text = clean_text(value)
        if len(text) >= min_chars and KHMER.search(text):
            unique[hashlib.sha256(text.encode("utf-8")).hexdigest()] = text
    # Split by a stable hash, not source order; duplicates can never cross splits.
    ordered = sorted(unique, key=lambda digest: hashlib.sha256(f"{seed}:{digest}".encode()).digest())
    if len(ordered) < 20:
        raise ValueError("At least 20 unique Khmer training documents are required")
    eval_count = max(1, min(len(ordered) - 1, math.ceil(len(ordered) * eval_fraction)))
    return [unique[key] for key in ordered[eval_count:]], [unique[key] for key in ordered[:eval_count]]


def download_and_prepare(args):
    from datasets import load_dataset

    check_revision(args.dataset_revision, "Dataset revision")
    if args.reviewed_dataset_revision != args.dataset_revision:
        raise ValueError("The reviewed dataset revision must exactly match the requested dataset revision")
    dataset = load_dataset(
        args.dataset, name=args.dataset_config or None, split=args.dataset_split,
        revision=args.dataset_revision, token=True, trust_remote_code=False,
    )
    if args.text_column not in dataset.column_names:
        raise ValueError(f"Text column {args.text_column!r} is missing; columns: {dataset.column_names}")
    dataset = dataset.select(range(min(len(dataset), args.max_documents)))
    return prepare_records(dataset[args.text_column], args.min_chars, args.eval_fraction, args.seed)

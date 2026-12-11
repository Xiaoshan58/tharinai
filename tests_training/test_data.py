import json
import tempfile
import unittest
from pathlib import Path

from training.data import check_revision, clean_text, load_benchmark, prepare_records
from training.run import parser, run, validate_args, validate_benchmark_tokenization


class CleaningTests(unittest.TestCase):
    def test_normalizes_and_removes_controls_but_preserves_khmer_joiners(self):
        self.assertEqual(clean_text("  ភាសា\u200dខ្មែរ\x00\n test \t "), "ភាសា\u200dខ្មែរ test")
        self.assertEqual(clean_text(None), "")

    def test_split_is_deterministic_and_deduplicated(self):
        docs = [f"នេះជាអត្ថបទសម្រាប់ការសាកល្បង {n}" for n in range(25)]
        train, evaluation = prepare_records(docs + docs[:3])
        self.assertEqual((train, evaluation), prepare_records(list(reversed(docs))))
        self.assertEqual(len(train) + len(evaluation), 25)
        self.assertFalse(set(train) & set(evaluation))
        with self.assertRaises(ValueError):
            prepare_records(["មួយ", "English"] * 20)

    def test_sha_must_be_immutable(self):
        check_revision("a" * 40, "revision")
        for revision in ["main", "A" * 40, "a" * 39]:
            with self.assertRaises(ValueError):
                check_revision(revision, "revision")


class BenchmarkTests(unittest.TestCase):
    def load(self, rows):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "benchmark.jsonl"
            path.write_text("\n".join(json.dumps(row, ensure_ascii=False) for row in rows), encoding="utf-8")
            return load_benchmark(path)

    def test_valid_benchmark_and_hash(self):
        rows = [{"prompt": f"សំណួរ {i}", "options": ["មួយ", "ពីរ"], "answer": 0} for i in range(10)]
        questions, digest = self.load(rows)
        self.assertEqual(len(questions), 10)
        self.assertEqual(len(digest), 64)

    def test_rejects_bad_questions_and_too_few(self):
        row = {"prompt": "សំណួរ", "options": ["មួយ", "ពីរ"], "answer": 0}
        with self.assertRaises(ValueError):
            self.load([row])
        for update in ({"answer": True}, {"options": ["មួយ", "មួយ"]}, {"prompt": "English"}):
            rows = [{**row, "prompt": f"សំណួរ {i}"} for i in range(10)]
            rows[0].update(update)
            with self.assertRaises(ValueError):
                self.load(rows)


class GateTests(unittest.TestCase):
    def test_revision_and_accuracy_gates(self):
        from unittest.mock import patch

        args = parser().parse_args([
            "--dataset-revision", "a" * 40, "--reviewed-dataset-revision", "b" * 40,
            "--model-revision", "c" * 40, "--text-column", "text", "--benchmark", "bench",
            "--hub-repo", "owner/model", "--min-accuracy", "0.5", "--output-dir", "out",
        ])
        with patch.dict("os.environ", {"HF_TOKEN": "test-token"}):
            with self.assertRaises(ValueError):
                validate_args(args)
            args.reviewed_dataset_revision = args.dataset_revision
            args.min_accuracy = float("nan")
            with self.assertRaises(ValueError):
                validate_args(args)
            args.min_accuracy = 0.5
            validate_args(args)

    def test_validate_only_cannot_enter_training(self):
        from unittest.mock import patch

        args = parser().parse_args([
            "--validate-only", "--dataset-revision", "a" * 40,
            "--reviewed-dataset-revision", "a" * 40, "--model-revision", "b" * 40,
            "--text-column", "text", "--benchmark", "bench", "--hub-repo", "owner/model",
            "--min-accuracy", "0.5", "--output-dir", "unused",
        ])
        tokenizer = lambda text, **kwargs: {"input_ids": [1]}
        questions = [{"prompt": "ខ្មែរ", "options": ["មួយ", "ពីរ"], "answer": 0}]
        with patch.dict("os.environ", {"HF_TOKEN": "test-token"}), \
             patch("training.run.load_benchmark", return_value=(questions, "hash")), \
             patch("training.run.download_and_prepare", return_value=(["train"], ["eval"])), \
             patch("training.run.prepare_tokenizer", return_value=tokenizer):
            run(args)

    def test_oversized_benchmark_option_rejected_before_training(self):
        tokenizer = lambda text, **kwargs: {"input_ids": list(range(len(text)))}
        questions = [{"prompt": "ខ្មែរ", "options": ["a" * 16, "b"], "answer": 0}]
        with self.assertRaises(ValueError):
            validate_benchmark_tokenization(tokenizer, questions, 16)


if __name__ == "__main__":
    unittest.main()

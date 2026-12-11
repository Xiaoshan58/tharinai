import importlib.util
import unittest
from types import SimpleNamespace
from unittest.mock import patch


HAS_HF = all(importlib.util.find_spec(name) for name in ("datasets", "transformers", "tokenizers"))


@unittest.skipUnless(HAS_HF, "Hugging Face dataset/tokenizer dependencies are not installed")
class LocalHuggingFaceTests(unittest.TestCase):
    def test_reviewed_dataset_and_tokenization(self):
        from datasets import Dataset
        from tokenizers import Tokenizer, models, pre_tokenizers
        from transformers import PreTrainedTokenizerFast

        from training.data import download_and_prepare
        from training.run import tokenize_documents

        texts = [f"នេះជាអត្ថបទសម្រាប់ការសាកល្បង {n}" for n in range(25)]
        dataset = Dataset.from_dict({"text": texts, "unused": list(range(25))})
        args = SimpleNamespace(
            dataset="owner/data", dataset_revision="a" * 40, reviewed_dataset_revision="a" * 40,
            dataset_config="", dataset_split="train", text_column="text", max_documents=25,
            min_chars=20, eval_fraction=0.1, seed=42,
        )
        with patch("datasets.load_dataset", return_value=dataset) as load:
            train, evaluation = download_and_prepare(args)
        self.assertEqual(len(train) + len(evaluation), 25)
        self.assertEqual(load.call_args.kwargs["revision"], "a" * 40)
        self.assertFalse(load.call_args.kwargs["trust_remote_code"])

        raw = Tokenizer(models.WordLevel({"[UNK]": 0, "[EOS]": 1}, unk_token="[UNK]"))
        raw.pre_tokenizer = pre_tokenizers.Whitespace()
        tokenizer = PreTrainedTokenizerFast(tokenizer_object=raw, unk_token="[UNK]", eos_token="[EOS]")
        encoded = tokenize_documents(train, tokenizer, max_length=16)
        self.assertEqual(encoded.column_names, ["input_ids"])
        self.assertTrue(all(2 <= len(row) <= 16 and row[-1] == tokenizer.eos_token_id
                            for row in encoded["input_ids"]))


if __name__ == "__main__":
    unittest.main()

# Opt-in Khmer fine-tuning

This is separate from the deployed app. THARIN AI currently calls hosted
DeepSeek (`deepseek-chat` by default) and Cloudflare Workers AI
(`@cf/meta/llama-4-scout-17b-16e-instruct` by default); neither model's
weights or a training framework are in this repository. This pipeline instead
fine-tunes a configurable pretrained decoder-only causal language model using
Hugging Face Transformers and Datasets. Its default is
`Qwen/Qwen2.5-0.5B`. It does not change or deploy the app's inference model.
Review the model's license and intended use before training or deployment.

## Trust and evaluation

No dataset revision has been reviewed by this implementation. A human must
inspect the exact Hugging Face dataset commit, configuration, split and text
column for provenance, license, consent, sensitive data, quality and suitability.
The SHA and checkbox are an operator attestation, not automatic certification.
The downloader rejects branch/tag revisions and remote dataset code. It reads
at most the first 10,000 rows by default; this may not be representative.
It normalizes Unicode and whitespace, drops controls and non-Khmer or short
texts, deduplicates, and makes a deterministic held-out document split.
No automatic schedule is enabled: a schedule must not bypass review of a new
dataset commit or benchmark.

Create a separate, human-reviewed **Khmer multiple-choice benchmark**, not
derived from or overlapping the training/held-out corpus. Store it as UTF-8
JSONL on `main` for Actions, with at least 10 unique Khmer prompts. Each line
has a `prompt`, at least two distinct `options`, and the zero-based integer
`answer`. This is a schema example only, not a usable benchmark:

```json
{"prompt":"សំណួរភាសាខ្មែរ", "options":["ជម្រើសទីមួយ","ជម្រើសទីពីរ"], "answer":0}
```

Only commit benchmark content that is approved for the repository's visibility.
Choose and justify a positive minimum accuracy **before** the run; random-guess
accuracy depends on the number of options. The evaluation reports held-out
causal language-model loss and perplexity, and benchmark accuracy based on mean
conditional token log-probability per option. This is a narrow understanding
proxy, not proof of broad Khmer language understanding, safety or improvement.
The held-out loss comes from the same reviewed dataset, not an external test.
No benchmark scores, baseline comparison or training results are available
until an actual job completes. Independently evaluate quality and safety before
deployment.

## Requirements and credentials

Use Python 3.10–3.12 and a trusted Linux GPU machine with CUDA-compatible
drivers and PyTorch. Start with at least 16 GB GPU memory and sufficient disk
for model, optimizer checkpoints and dataset cache; actual needs vary. The
default is full fine-tuning (not quantized), batch size 1, gradient accumulation
8, sequence length 256 and 100 steps. Smaller limits or a larger GPU may be
needed. A CPU run is possible only with explicit `--allow-cpu` and is not
recommended for a full run. GitHub-hosted runners are not used for training.

Install `training/requirements.txt` in an isolated virtual environment. For
private datasets, the token must have read access; to publish, it also needs
permission to create and write a **new private** model repository under the
chosen account. For Actions, configure `HF_TOKEN` as a GitHub Actions secret.
For local use, securely set it in your environment without putting it into
shell history or a tracked file. Never pass it as an argument or print it.

## First Actions job

1. Merge this pipeline and a reviewed, independent benchmark JSONL into
   `main`. Inspect the dataset on Hugging Face; note its full 40-character
   lowercase commit SHA, configuration, split and plain-text column. Review
   the model and note the full commit SHA of `Qwen/Qwen2.5-0.5B`.
2. Set the repository Actions secret `HF_TOKEN`. Provision a persistent,
   trusted self-hosted runner with labels `self-hosted`, `linux`, `x64`, `gpu`,
   Python, CUDA drivers and disk space. Restrict who can modify `main`, run
   workflows and access the runner: workflow code executes with the token and
   can access local files. Do not share this runner with untrusted projects.
3. In **Actions → Reviewed Khmer fine-tuning → Run workflow**, select `main`.
   Enter the reviewed dataset SHA, configuration (blank for default), split,
   text column, benchmark path relative to the repository root, and model SHA.
   Check the dataset review attestation. Enter a justified minimum accuracy,
   a new model ID such as `Xiaoshan2588/tharin-khmer-run1`, and a unique
   `recovery_id`. The workflow runs only on `main` with the attestation.
4. The job installs dependencies, validates the reviewed dataset, benchmark and
   tokenizer, and then trains on the self-hosted GPU. Inspect the job summary
   and metrics artifact. A report with `status: evaluated` is **not** a
   published model; `status: published` includes the verified Hub commit.
   Failure or cancellation is not a successful training run.

Training saves optimizer/model checkpoints under
`$RUNNER_WORKSPACE/tharin-training/<recovery_id>/checkpoints` and writes
per-attempt logs and reports as Actions artifacts. To resume after interruption,
rerun with the same inputs and `recovery_id` on the **same persistent runner**.
The latest Trainer checkpoint is used; changing parameters, benchmark content
or pipeline code is rejected. If the latest checkpoint is corrupt, inspect and
remove only that specific checkpoint directory, then resume from an earlier
complete one. A lost runner or ephemeral disk cannot resume. Treat checkpoints
and dataset caches as sensitive; apply access controls and retention policies.

The final model and tokenizer are saved and reloaded locally only after all
steps complete. Finite held-out loss and the benchmark threshold are mandatory.
Publication creates a new private Hub repo and commits all final files in one
commit; intermediate Trainer checkpoints are never uploaded. If repo creation
succeeds but publication fails, the empty repo may need manual removal before
retrying the same run; inspect its state first. If publication succeeded but
the final verification/report failed, inspect the Hub commit before taking
action. Never reuse an existing model repo ID; start a new run/ID for changes.

## Local commands

From the repository root, after review and with `HF_TOKEN` set:

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r training/requirements.txt
python -m training.run \
  --dataset-revision REVIEWED_40_CHARACTER_SHA \
  --reviewed-dataset-revision REVIEWED_40_CHARACTER_SHA \
  --dataset-split train --text-column REVIEWED_COLUMN \
  --benchmark path/to/reviewed-benchmark.jsonl \
  --model-revision MODEL_40_CHARACTER_SHA \
  --output-dir /secure/path/run1 \
  --hub-repo Xiaoshan2588/NEW_MODEL_REPO \
  --min-accuracy 0.6 --validate-only
```

Replace every placeholder and the illustrative threshold with reviewed values.
After validation succeeds, rerun the same command **without** `--validate-only`
to train, evaluate and publish. `--help` lists options including model,
dataset configuration, sample limit, batch size and training steps. Use a new
output directory for every distinct configuration. Local reports are written
to the output directory by default; `--report-dir` can isolate attempt reports.
The validation command downloads data and the tokenizer but does not train or
publish.

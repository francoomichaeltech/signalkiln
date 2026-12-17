# Replay evaluation data

Ground truth for the SignalKiln replay evaluation, exported from public GitHub history.

## Contents

- `ground-truth/OWNER-NAME.jsonl`: one line per closed issue with metadata only
  (number, dates, state reason, labels, duplicate links, closing pull requests).
  Issue titles and bodies are not stored in this repository.
- Full exports with titles and bodies are published as a GitHub release asset
  named `replay-data-2026-12-16`, so evaluations can be repeated on the same text.

## Source and window

Repositories: psf/black, pypa/pip, python-poetry/poetry, prettier/prettier, vitejs/vite.
Window: issues closed from 2024-01-01 to 2026-11-30.
Exported with `packages/replay` on 2026-12-16.

## Ground-truth rule

A duplicate pair is an issue a maintainer linked to its original, either by the GitHub
duplicate mark (recorded on the original issue and inverted) or by a "Duplicate of #N"
comment from an owner, member or collaborator. Issues closed as duplicate without a known
original only score whether a duplicate was detected. Precision is reported per repository,
then pooled.

When both directions are recorded (issue A is marked a duplicate of issue B and issue B
of issue A), the earlier-created issue is treated as the original: only the direction
pointing from the later-created issue to the earlier-created one counts as a positive,
and the inverted direction is dropped and reported as a reciprocal pair dropped.

## Retrieval and scoring

Candidates are retrieved only from issues created before the report. The default
retrieval method is reciprocal rank fusion (constant 60) of three BM25 rankers: full
text (title weight 2 plus body), title only, and a signals field built from error
lines, exception names, file paths and code identifiers extracted from the body. The
default k is 10; `--retrieval bm25` keeps the original single full-text BM25 ranker for
comparison, and recall@5, @10 and @20 over eligible positives are reported for both.

Precision is reported two ways. Strict precision counts a flagged item as correct only
when the flagged original equals the ground-truth original. Cluster precision counts it
as correct when the flagged candidate is in the same connected component of the
ground-truth duplicateOf graph as the item (clusters are built after reciprocal
directions are dropped). A flag on a negative is a false positive under both definitions.

The duplicate rules were checked on psf/black before the full run.

## Reproduce

    GITHUB_TOKEN="$(gh auth token)" pnpm --filter @signalkiln/replay export -- --repo OWNER/NAME --since 2024-01-01 --until 2026-11-30 --out OWNER-NAME.jsonl

The index is produced from each export with jq, keeping only the metadata fields listed above.

## Duplicate check results (2026-12-16)

Full run on all five repositories with the model, retrieval by reciprocal rank fusion, k = 10.
Strict counts a flag as correct only when it names the ground-truth original. Cluster also accepts
any issue in the same duplicate cluster.

| Repository           | Eligible | Recall@10 | Flagged | Strict correct | Strict precision | Cluster correct | Cluster precision |
| -------------------- | -------- | --------- | ------- | -------------- | ---------------- | --------------- | ----------------- |
| prettier/prettier    | 18       | 0.722     | 1       | 1              | 1.000            | 1               | 1.000             |
| psf/black            | 9        | 0.556     | 2       | 1              | 0.500            | 1               | 0.500             |
| pypa/pip             | 6        | 0.667     | 0       | 0              | n/a              | 0               | n/a               |
| python-poetry/poetry | 13       | 0.769     | 3       | 3              | 1.000            | 3               | 1.000             |
| vitejs/vite          | 77       | 0.519     | 19      | 9              | 0.474            | 13              | 0.684             |
| Pooled               | 123      | 0.585     | 25      | 14             | 0.560            | 18              | 0.720             |

Both precisions are below the 0.8 target. Nine model calls stopped at the token limit and count as
Unverified. Total model cost was about 1.38 USD.

### Flags on negatives, for review

These issues were not marked as duplicates by maintainers, so they count as false positives.
Some may be unmarked duplicates; readers can judge from the linked issues.

- psf/black: https://github.com/psf/black/issues/5099
- vitejs/vite: https://github.com/vitejs/vite/issues/16323
- vitejs/vite: https://github.com/vitejs/vite/issues/19026
- vitejs/vite: https://github.com/vitejs/vite/issues/19245
- vitejs/vite: https://github.com/vitejs/vite/issues/22355

The verification rules were checked on psf/black before this run, so black is not an independent test set.

## Already-fixed replay eval (2026-12-16)

Replays the already-fixed check on issues whose fix commit is known, using the smoke
pipeline unchanged: `findFixCandidates`, `FIXED_SYSTEM_PROMPT`, the fix proposal schema
and `verifyFixProposal`.

### Method

Inputs are a replay export (`psf-black.jsonl`) and a local git mirror of the repository.

- An issue is eligible when it has a merged closing pull request whose merge commit
  exists in the mirror; the earliest merged PR by `mergedAt` is used.
- The reported tag is the latest tag reachable from `mergeCommit~1` (by tag creation
  date). The issue is skipped when no tag is reachable, or when that tag is not older
  than the negative report instant (`mergedAt - 24h`).
- Positive: the same issue with `reportedAt = mergedAt + 24h`. Expected: the merge
  commit, labelled `fixed-unreleased` when no tag containing it was created before
  `reportedAt`, otherwise `likely-fixed:<that tag>`.
- Negative: the same issue with `reportedAt = mergedAt - 24h`. Expected: no verified fix.
- Report text is the title plus the body, with issue references always masked. No claim
  extraction runs, so paths and symbols are empty and the candidate search relies on the
  small-window rule and the message ranker. Model calls use `maxTokens` 1000; a truncated
  call counts as Unverified.
- Eligible issues are shuffled with the seed and the first `--sample` are kept; each
  yields one positive and one negative case.
- `--no-model` runs the candidate search only and reports the candidate hit rate and
  window sizes; `--rescore` recomputes every metric from a saved results file without git
  or model calls; `--force` overwrites an existing results file.
- Results go to `eval/results/fixed-<date>-<mode>.json` with issue numbers, SHAs, tags,
  labels, statuses and costs only, never report text.

Reproduce (2026-12-16 runs):

    pnpm --filter @signalkiln/eval fixed -- --input ~/scratch/replay/psf-black.jsonl --repo ~/scratch/demo --sample 25 --seed 42 --no-model
    pnpm --filter @signalkiln/eval fixed -- --input ~/scratch/replay/psf-black.jsonl --repo ~/scratch/demo --sample 25 --seed 42

Of 531 issues, 248 have a merged closing PR, 1 has no merge commit in the mirror, 13 were
skipped because the reported tag was not older than `mergedAt - 24h`, and 234 were
eligible. Seed 42 sampled 25 issues (25 positives, 25 negatives). The candidate search is
identical in both runs: candidate hit rate 0.960 (24/25), window sizes over all 50 cases
min 5, median 21.5, max 151.

### Results (model run, 2026-12-16)

From `eval/results/fixed-2026-12-16-model.json`. Precision counts a verified flag as
correct only when a positive is flagged with its merge commit; recall counts those flags
over all positives; label correctness compares the verification label with the expected
one over the flagged positives.

| Repository | Positives | Negatives | Candidate hit rate | Flagged | Precision     | Recall        | Label correct | False flags | Truncated calls | Total cost (USD) |
| ---------- | --------- | --------- | ------------------ | ------- | ------------- | ------------- | ------------- | ----------- | --------------- | ---------------- |
| psf/black  | 25        | 25        | 0.960 (24/25)      | 15      | 0.933 (14/15) | 0.560 (14/25) | 14/14         | 1           | 3               | 0.493            |

#### Cost and calls by served model

Computed from the results file; the served models are the ones the auto router picked
per call.

| Served model                       | Calls | Total cost (USD) |
| ---------------------------------- | ----- | ---------------- |
| deepseek-v4p1-flash-1214-ultrafast | 29    | 0.079            |
| glm-5p3                            | 13    | 0.126            |
| kimi-k3p1-pro-ultrafast            | 8     | 0.287            |
| Total                              | 50    | 0.493            |

### Second run (2026-12-17)

This run used the same sample of 25 issues and seed 42, and the same candidate
search and model settings. The fix-quote rule changed to match conservative word
variants after stripping suffixes `ing`, `ed`, `es`, or `s`, and after removing a
leading `re`.

| Run        | Flags |     Precision |        Recall | Label correctness | False flags | Truncated calls |      Cost |
| ---------- | ----: | ------------: | ------------: | ----------------: | ----------: | --------------: | --------: |
| 2026-12-16 |    15 | 0.933 (14/15) | 0.560 (14/25) |             14/14 |           1 |               3 | 0.493 USD |
| 2026-12-17 |    15 | 0.933 (14/15) | 0.560 (14/25) |             14/14 |           1 |               2 | 0.227 USD |

The rule did not change precision or recall on this sample. It was added after a live
miss on psf/black issue 2424, so psf/black 2424 is not independent evidence for the
change.

Misses on positives in the second run, by reason code:

- model-error (truncated at maxTokens 1000): #4980, #4288.
- quotes-do-not-match: #4762, #1654, #5209, #4465, #5379, #4944, #4950.
- no-commit: #3855, #4588.

### Misses on positives

Eleven positives were not verified, with their reason codes:

- model-error (truncated at maxTokens 1000): #4980, #4288.
- quotes-do-not-match: #4762, #1654, #4588, #4599, #5209, #5379, #4944, #4950.
- candidate miss: #3855 — the merge commit `1e6d48e43718ca534da4da600c9f591e949b2c17`
  was not among the 40 candidates (the only no-model miss), and the model's reason code
  was no-commit.

The third truncated call was on the negative of #3855.

### False flag on negative #4731

On the negative (the same report 24h before the merge), the check verified commit
`0f376e0c35bcb29f87ce18eace30333a3e105841`, labelled fixed-unreleased. From `git log` in
the mirror:

- Flagged commit `0f376e0c35bcb29f87ce18eace30333a3e105841`: "Fix crashes when fmt
  directives are indented (#4856)".
- The issue's actual fix, the earliest merged closing PR `1b342ef5b0433fc1ed61a7e05a65744bef706fc9`:
  "Fix crash when multiple `# fmt: skip` comments are used in multi-part if-clause
  (#4731) (#4872)".

### Limits

- One repository (psf/black), and the fix verification rules were checked on black
  before this run, so black is not an independent test set.
- 25 sampled issues of 234 eligible, with seed 42.
- Negatives are the same reports 24h before the merge, not independently reported bugs.
- 23 of the 25 positives expect `fixed-unreleased`; the two exceptions (#1951, #3855)
  expect `likely-fixed:26.10.0`, and #1951 was verified with that label, so the
  likely-fixed label is exercised exactly once. The `fixed-unreleased` label dominates
  because the sample window holds few release tags between the reported tags and the
  report instants.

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

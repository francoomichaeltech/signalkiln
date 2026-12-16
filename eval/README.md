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

## Reproduce

    GITHUB_TOKEN="$(gh auth token)" pnpm --filter @signalkiln/replay export -- --repo OWNER/NAME --since 2024-01-01 --until 2026-11-30 --out OWNER-NAME.jsonl

The index is produced from each export with jq, keeping only the metadata fields listed above.

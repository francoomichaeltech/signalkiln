# SignalKiln

SignalKiln is a GitHub Action that checks the claims in every new issue and pull request against your repository, reproduces reported bugs in a sandbox, and posts one Evidence Card, for maintainers of open-source projects.

[![CI](https://github.com/francoomichaeltech/signalkiln/actions/workflows/ci.yml/badge.svg)](https://github.com/francoomichaeltech/signalkiln/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/francoomichaeltech/signalkiln)](https://github.com/francoomichaeltech/signalkiln/releases)
[![License](https://img.shields.io/github/license/francoomichaeltech/signalkiln)](LICENSE)

[Website](https://signalkiln.vercel.app) · [Live demo](https://signalkiln.vercel.app/demo) · [Results](https://signalkiln.vercel.app/results) · [GitHub Marketplace](https://github.com/marketplace/actions/signalkiln) · [Install guide](docs/install.md)

![Evidence Card for issue 7 on signalkiln-demo: Claims, Already fixed, Duplicate and Reproduction checks with their statuses, evidence, models and costs](docs/images/evidence-card.png)

## Table of contents

- [Why](#why)
- [What you get](#what-you-get)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Checks](#checks)
- [What appears on GitHub](#what-appears-on-github)
- [Results](#results)
- [Cost](#cost)
- [Configuration](#configuration)
- [Limitations](#limitations)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Security](#security)
- [How this was built](#how-this-was-built)
- [License](#license)

## Why

Plausible issues and pull requests now arrive faster than volunteers can verify them, and triaging them takes hours maintainers do not have:

- "Has basically made the security list almost entirely unmanageable, with enormous duplication." — Linus Torvalds, CNX Software, December 2, 2026.
- "20 to 50 reports in a week could be a full day just reviewing." — RubyGems maintainers, LeadDev, February 17, 2026.
- Make "the LLM+reporter do a larger share of the work to reduce the time spent triaging." — Willy Tarreau, The Register, April 6, 2026.

## What you get

SignalKiln keeps one Evidence Card comment on each issue and pull request. Every check ends as Verified, Failed, or Unverified; only deterministic code sets a status, and every status names the evidence behind it. This is the real card on [signalkiln-demo issue 7](https://github.com/francoomichaeltech/signalkiln-demo/issues/7), taken from [apps/web/data/snapshot.json](apps/web/data/snapshot.json):

| Check         | Status     | Evidence                                                                                                                                                                                                          | Model                                | Cost    |
| ------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------- |
| Claims        | Verified   | `bug.py`: not part of the repository (likely the reporter's own file). `23.9.1`: verified (version). `--check`: verified (flag). `--diff`: verified (flag). 2 claims of kinds SignalKiln cannot check yet (error) | `deepseek-v4p1-flash-1214-ultrafast` | $0.0016 |
| Already fixed | Unverified | version 23.9.1 from the report's claims. searched 931 commits after 23.9.1; 40 candidates sent; none verified. The model proposed no fix commit.                                                                  | `deepseek-v4p1-flash-1214-ultrafast` | $0.0088 |
| Duplicate     | Unverified | The model proposed no duplicate.                                                                                                                                                                                  | `glm-5p3`                            | $0.0009 |
| Reproduction  | Verified   | reported tag 23.9.1; HEAD 316fa27; reported last line BUG_PRESENT; HEAD last line BUG_PRESENT; reproduces on reported tag and on HEAD; script accepted on attempt 2 of 3                                          | `deepseek-v4p1-flash-1214-ultrafast` | $0.0213 |

Summary: 3 claims verified at 23.9.1. Labels: `verified-repro`.

## Quick start

1. Add the model key. In Settings, Secrets and variables, Actions, create the secret `SIGNALKILN_LLM_API_KEY`.
2. Allow the actions. If your repository limits which actions may run, allow `francoomichaeltech/signalkiln`, `actions/checkout`, `actions/upload-artifact`, and `actions/download-artifact`.
3. Add the three workflows to `.github/workflows` on your default branch. The evidence-job workflow is:

```yaml
name: SignalKiln

on:
  issues:
    types: [opened, edited, reopened]

jobs:
  evidence:
    permissions:
      contents: read
      issues: write
    runs-on: ubuntu-latest
    outputs:
      repro-planned: ${{ steps.signalkiln.outputs.repro-planned }}
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: francoomichaeltech/signalkiln@v1
        id: signalkiln
        with:
          mode: check
          api-key: ${{ secrets.SIGNALKILN_LLM_API_KEY }}
          github-token: ${{ github.token }}
      - uses: actions/upload-artifact@v7
        if: steps.signalkiln.outputs.repro-planned == 'true'
        with:
          name: signalkiln-repro-plan
          path: ${{ runner.temp }}/signalkiln/repro-plan.json
          if-no-files-found: error
```

The full files for the issue workflow, the pull request integrity workflow and the report workflow are in [docs/install.md](docs/install.md).

## How it works

The model proposes. Code decides.

1. An item arrives: a new or edited issue, or a pull request, starts the workflow in your repository.
2. The model proposes: it lists the claims, picks candidate fixes and duplicates, and writes a short reproduction script.
3. Code verifies: searches, git history, exit codes, and test results decide each status. Nothing else can.
4. One card is posted: the same comment is edited on every run, with labels only from checks that proved them.

| Lane          | Events                     | Holds                                                                                         | Never                                                      |
| ------------- | -------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Trusted job   | `issues`, `workflow_run`   | The model key                                                                                 | Never checks out or runs pull request code                 |
| Untrusted job | `pull_request`             | No secrets, a read-only token, network disabled, memory and time limits                       | Never sees the model key                                   |
| Handoff       | Artifact between the lanes | A JSON result capped at 64 KB, schema-checked, matched to the open pull request's head commit | Never accepted for another commit or a closed pull request |

## Checks

| Check                  | Model proposes                                          | Code decides                                                                                             | Languages    |
| ---------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------ |
| Claim check            | Files, symbols, flags and versions with verbatim quotes | Looks each one up at the version the reporter used                                                       | Any language |
| Already fixed          | Candidate commits and matching quotes                   | Searches commits after the reported release and verifies both quotes                                     | Any language |
| Duplicates             | An earlier issue and matching quotes                    | Verifies both quotes and the match rule; nothing is closed                                               | Any language |
| Reproduction           | A script that embeds the reporter's input verbatim      | Validates the script, runs it on the reported tag and on HEAD with the network off, and reads the marker | Python       |
| Pull request integrity | Nothing; no model is called                             | Runs the change's tests before and after and audits the diff for weakened tests                          | Python       |
| Ask-back               | One question asking for the missing evidence            | Adds it to the card once                                                                                 | Any language |

## What appears on GitHub

- One Evidence Card comment per item, edited in place on every run, showing each check's status, evidence, served model and cost.
- Labels, added and removed only when the matching check result exists: `verified-repro`, `likely-fixed:<version>`, `duplicate-candidate`, `claims-unverified`, `needs-evidence`, and `weakened-tests`. Other labels are never touched.
- Ask-back: when evidence is missing, the card asks the contributor for exactly that, once.
- SignalKiln never closes, approves, or merges anything.

## Results

Each check is replayed against closed items from public repositories and compared with what maintainers decided. Numbers are reported as measured, including misses. Every miss is listed in [eval/README.md](eval/README.md).

Already fixed (psf/black, 25 positives and 25 negatives, seed 42; candidate hit rate 0.960, 24 of 25, in both runs):

| Run        | Flags | Precision        | Recall           | Release label | False flags    | Truncated calls | Model cost |
| ---------- | ----- | ---------------- | ---------------- | ------------- | -------------- | --------------- | ---------- |
| 2026-12-16 | 15    | 0.933 (14 of 15) | 0.560 (14 of 25) | 14 of 14      | 1 (issue 4731) | 3               | $0.493     |
| 2026-12-17 | 15    | 0.933 (14 of 15) | 0.560 (14 of 25) | 14 of 14      | 1 (issue 4731) | 2               | $0.227     |

Both runs meet the 0.8 precision target on a small sample from one repository whose rules were tuned on it.

Duplicates (psf/black, pypa/pip, python-poetry/poetry, prettier/prettier and vitejs/vite, 123 eligible pairs):

| Run                 | Retrieval | Flags | Strict precision | Cluster precision | Recall@5 | Recall@10 | Recall@20 | False positives | Model cost  |
| ------------------- | --------- | ----- | ---------------- | ----------------- | -------- | --------- | --------- | --------------- | ----------- |
| 2026-12-16 model    | rrf       | 25    | 0.560 (14 of 25) | 0.720 (18 of 25)  | 0.512    | 0.585     | 0.659     | 5               | about $1.38 |
| 2026-12-16 no-model | bm25      | 0     | n/a              | n/a               | 0.504    | 0.585     | 0.642     | 0               | $0          |

Both precisions are below the 0.8 target.

Live runs on signalkiln-demo (from [apps/web/data/snapshot.json](apps/web/data/snapshot.json)):

- Issue 4: already fixed by 7d21b9b, first released in 26.12.0 (label `likely-fixed:26.12.0`).
- Issue 7: the reporter's input prints BUG_PRESENT on 23.9.1 and on HEAD 316fa27, so the bug still reproduces in the default style.
- Pull request 5: verified; 3 of 4 selected tests fail before the change and 4 of 4 pass after it.
- Pull request 8: from a fork; flagged for an added skip marker at tests/test_black.py:188 (label `weakened-tests`).

## Cost

Observed model cost per item on signalkiln-demo, from [apps/web/data/snapshot.json](apps/web/data/snapshot.json). Each check cost is the value recorded in the snapshot; the total is their sum.

| Item                     | Claims       | Already fixed | Duplicate     | Reproduction                 | Total   |
| ------------------------ | ------------ | ------------- | ------------- | ---------------------------- | ------- |
| Issue 3                  | $0.00305829  | $0.00488034   | $0 (no model) | $0.03710934                  | $0.0450 |
| Issue 4                  | $0.000342765 | $0.004879875  | $0.0022776    | $0.046088625                 | $0.0536 |
| Issue 7                  | $0.001574445 | $0.0088425    | $0.00088418   | $0.021313665                 | $0.0326 |
| Pull requests 5, 6 and 8 | none         | none          | none          | none; integrity is code only | $0      |

The evaluation runs cost $0.493 and $0.227 for the two already-fixed runs and about $1.38 for the duplicate run. Pull request integrity checks cost nothing because no model is called. Costs are the ones the provider reported; when a provider reports no cost, the card says so instead of estimating.

## Configuration

- Policy file: a `.signalkiln.yml` file in the repository root; see [example.signalkiln.yml](example.signalkiln.yml).
- Action inputs, read from [action.yml](action.yml):

| Input             | Default                                             | Description                                                            |
| ----------------- | --------------------------------------------------- | ---------------------------------------------------------------------- |
| `mode`            | `check`                                             | Lane mode: check, reproduce, finalize, integrity, or integrity-report. |
| `api-key`         | Required                                            | API key for the OpenAI-compatible model provider.                      |
| `base-url`        | Provider default                                    | Chat completions base URL.                                             |
| `model`           | Provider default                                    | Model name to use.                                                     |
| `response-format` | Provider default                                    | `json_schema` or `json_object`.                                        |
| `github-token`    | `${{ github.token }}`                               | GitHub token used to post and update the Evidence Card.                |
| `bot-login`       | `github-actions[bot]` when `GET /user` is forbidden | Comment author login used to find and update the Evidence Card.        |

- Provider settings: Fireworks with automatic routing on open-weight models by default; any OpenAI-compatible chat completions endpoint works through `base-url`, `model` and `response-format`.

## Limitations

- The already-fixed check sends at most 40 candidate commits to the model. A fix outside them is not found.
- Reproduction and the before-and-after test run support Python only.
- Reproduction scripts are written by a model. Code validates them and limits them to a temporary directory, but a weak script can miss a real bug.
- Very long reports can stop the model at its token limit. The card then says so.
- Matching rules were tuned on psf/black and measured on small samples.

## Roadmap

Not built yet. These are plans, not features:

- A GitHub App with sign-in for private repositories and a hosted view across many repositories.
- Run history.
- Reproduction for more languages.
- Larger evaluation sets.

## Contributing

Contributions are welcome; read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the main scripts, how to add a check or a reproduction language, and the commit rules.
Bug fixes start with a failing test, and every change must pass `pnpm typecheck`, `pnpm lint` and `pnpm test`.
By contributing you agree that your changes are licensed under Apache-2.0.

## Security

Report vulnerabilities privately through the repository Security tab ("Report a vulnerability"), not in public issues; see [SECURITY.md](SECURITY.md).

## How this was built

SignalKiln was built by one developer for the Fireworks Ultra-fast Buildathon (December 2026) with AI assistance, disclosed here as the event rules require. Most of the code was written by Claude Code running on Fireworks Nexus Auto, which routes to open-weight models. On December 17 and 18, while Nexus credits were low, another AI coding assistant wrote parts of the user interface and internal plumbing. Planning, specifications and code review were done with an AI chat assistant. The author directed the work, made the design and security decisions, reviewed every change and ran the full test suite before each commit. The first commit in this repository is 8d2d7ab on 2026-12-16.

An earlier static HTML concept and plan named SignalKiln existed before the event; no code from it is used in this repository.

## License

Apache-2.0: you may use, modify and distribute this project, including commercially, as long as you keep the license and notices. See [LICENSE](LICENSE).

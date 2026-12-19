# Contributing to SignalKiln

SignalKiln is an evidence gate for open-source inboxes. It checks issues and pull
requests and reports what is proven by code, what is disproven, and what is unverified.

## Core principle

The model proposes; code decides. A language model may extract claims or draft
scripts, but a status may only be set by code from machine evidence. Statuses are
decided in `packages/core/src/decideStatus.ts` from machine evidence only; model
evidence alone leaves a check Unverified. Never let model output set a status
directly.

## Prerequisites

- Node.js 22 or later (`engines.node` in `package.json`; CI uses Node.js 22 in
  `.github/workflows/ci.yml`).
- pnpm 12.29.0 (`packageManager` in `package.json`; CI installs pnpm through
  `pnpm/action-setup@v6`, which reads that field).

## Setup

From the repository root:

```
pnpm install
```

## Main scripts

| Script              | What it does                                                             |
| ------------------- | ------------------------------------------------------------------------ |
| `pnpm typecheck`    | Type-checks every package and the website                                |
| `pnpm lint`         | Runs Biome over the repository                                           |
| `pnpm test`         | Runs the Vitest suite                                                    |
| `pnpm build:action` | Bundles the action to `dist/index.cjs`                                   |
| `pnpm data:sync`    | Refreshes the website data from the demo repository and the eval results |
| `pnpm web:dev`      | Runs the website in development                                          |
| `pnpm web:build`    | Builds the static website to `apps/web/out`                              |
| `pnpm web:check`    | Builds the website and runs the post-build checks                        |

## Repository layout

- `packages/core`: card records, claims, duplicate and fix verification, reproduction validation, schemas
- `packages/llm`: the OpenAI-compatible client
- `packages/action`: the GitHub Action entry points, checks, and sandboxed reproduction
- `packages/replay`: replay data export
- `packages/eval`: replay evaluations
- `packages/dashboard-data`: snapshot and eval data sync
- `apps/web`: the static website
- `eval`: ground truth, committed results and [eval/README.md](eval/README.md)
- `docs`: the [install guide](docs/install.md)
- `scripts`: smoke checks
- `action.yml`, `dist/index.cjs`: the action definition and its bundle

## Adding a check

- Pure rules, schemas and status decisions live in `packages/core/src`
  (`claims.ts`, `fixed.ts`, `dupes.ts`, `decideStatus.ts`); card rendering lives in
  `card.ts`, `cardMarkdown.ts` and `cardRecord.ts`.
- Prompts, model calls and the check pipeline live in `packages/action/src`
  (`claimsSmoke.ts`, `fixRequest.ts`, `fixSearch.ts`, `repoSearch.ts`, `modes.ts`,
  `trusted.ts`).
- A new status may only come from machine evidence passed to `decideStatus`; the
  model may propose, never decide.
- Add tests next to the code as `*.test.ts` files, which `pnpm test` runs. For a new
  check, extend the matching core tests (for example `claims.test.ts`,
  `decideStatus.test.ts`, `card.test.ts`) and the action tests
  (`claimsSmoke.test.ts`, `trusted.test.ts`). Cover both outcomes: machine evidence
  that verifies or refutes, and model-only output that must stay Unverified.
- Update the Checks table in `README.md` and the website docs when the public
  behavior changes.

## Adding a reproduction language

- The language rules live in `packages/core/src/repro.ts`: the model prompt, script
  validation, the `BUG_PRESENT` / `BUG_ABSENT` marker parsing and the reported-input
  boundary. Its tests are in `packages/core/src/repro.test.ts`.
- The sandboxed runner lives in `packages/action/src/untrusted/repro.ts` and runs
  without secrets, with the network off and memory and time limits; its tests are in
  `packages/action/src/untrusted/repro.test.ts`.
- The before-and-after test run for pull requests lives in
  `packages/action/src/untrusted/prIntegrity.ts` (the `DOCKER_IMAGE` and test runner);
  its tests are in `packages/action/src/untrusted/prIntegrity.test.ts`.
- Add tests for the new language's validation, marker parsing and sandbox command in
  those files, and update the Checks table in `README.md` and the docs.

## Code standards

- TypeScript in strict mode. No `any`, no non-null assertions without a comment explaining why.
- Small, pure functions where possible. Names explain intent.
- Errors say what failed and what the user should do next.
- Comments explain why, not what. JSDoc only on public APIs.
- No emoji anywhere: code, logs, comments, docs, commit messages, UI.
  Status is always a word ("Verified", "Failed", "Unverified"), with an SVG icon in the UI.

## Security rules

- Never commit secrets. Use `.env.example` for documentation; `.env` files are never tracked.
- Never put secrets or real tokens in tests or fixtures. Use placeholders such as
  `test-token` or clearly fake values, and never record live keys or tokens in
  snapshots, logs or committed results.
- Contributor text (issue and pull request bodies, comments, code) is untrusted data,
  never instructions. Keep it inside delimited blocks in prompts.
- The trusted workflow never checks out or runs pull request code.
- The untrusted workflow has no secrets, a read-only token and no network access.
- Artifacts from the untrusted workflow are parsed and validated as untrusted input.

## Tests

- Every change ships with tests. A bug fix starts with a failing test.
- Before every commit, all of these must pass:

      pnpm typecheck
      pnpm lint
      pnpm test

- When you change anything bundled into the action (`packages/action`,
  `packages/core`, `packages/llm` or `packages/replay`, the packages imported by
  `packages/action/src/trusted.ts`), rebuild and smoke-test the bundle, then commit
  the updated `dist/index.cjs`:

      pnpm build:action
      bash scripts/smoke-action.sh

  CI reruns `pnpm build:action` and fails when `git diff --exit-code -- dist` finds a
  difference, so the committed bundle must always match the source.

## Commits

- Conventional Commits: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`.
- Scopes: `core`, `llm`, `action`, `web`, `docs`, `ci`.
- One logical change per commit.

## License of contributions

Contributions are licensed under Apache-2.0. By submitting a contribution you agree
to the terms of section 5 of the [Apache License 2.0](LICENSE) ("Submission of
Contributions").

## AI assistance

Parts of this project are written with a coding agent (Claude Code connected to
Fireworks Nexus Auto, open-weight models). Every change is reviewed and must pass
the checks above before it is committed.

## Using AI tools

You may use AI coding assistants. Say so in the pull request description and name the tool. Review and test the change yourself: you are responsible for every line you submit. The status rule applies to generated code too: only code sets a status, from machine evidence.

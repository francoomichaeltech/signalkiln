# Contributing to SignalKiln

SignalKiln is an evidence gate for open-source inboxes. It checks issues and pull
requests and reports what is proven by code, what is disproven, and what is unverified.

## Core principle

The model proposes; code decides. A language model may extract claims or draft
scripts, but only deterministic code sets a check status (verified, failed,
unverified). Never let model output set a status directly.

## Code standards

- TypeScript in strict mode. No `any`, no non-null assertions without a comment explaining why.
- Small, pure functions where possible. Names explain intent.
- Errors say what failed and what the user should do next.
- Comments explain why, not what. JSDoc only on public APIs.
- No emoji anywhere: code, logs, comments, docs, commit messages, UI.
  Status is always a word ("Verified", "Failed", "Unverified"), with an SVG icon in the UI.

## Security rules

- Never commit secrets. Use `.env.example` for documentation; `.env` files are never tracked.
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

## Commits

- Conventional Commits: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`.
- Scopes: `core`, `llm`, `action`, `web`, `docs`, `ci`.
- One logical change per commit.

## AI assistance

Parts of this project are written with a coding agent (Claude Code connected to
Fireworks Nexus Auto, open-weight models). Every change is reviewed and must pass
the checks above before it is committed.

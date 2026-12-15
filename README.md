# SignalKiln

SignalKiln is an evidence gate for open-source inboxes. When a new issue or pull
request arrives, it extracts the claims in the contributor's text, runs
deterministic checks against the actual code, and reports for each claim what is
proven by machine evidence ("Verified"), what is disproven ("Failed"), and what
remains "Unverified" - so a maintainer reads a report grounded in evidence
instead of taking the description at face value. Language models may extract
claims or draft scripts, but only deterministic code sets a check status.

**Status: early development.** The repository is a scaffold; the trusted and
untrusted entrypoints, checks, and Fireworks client are typed placeholders.

## Running the checks

Requires Node.js 22 or later and pnpm. From the repository root:

    pnpm install
    pnpm typecheck
    pnpm lint
    pnpm test

To rewrite formatting:

    pnpm format

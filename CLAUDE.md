# Instructions for coding agents

Follow every rule in the contributing guide:

@CONTRIBUTING.md

## Additional rules for agents

- Work in small steps. After each step run `pnpm typecheck && pnpm lint && pnpm test`
  and show the real output. Do not claim success without that output.
- Do not run `git commit` or `git push`. The maintainer reviews and commits.
- Never read, print or write secrets. Do not open `.env` files.
- Do not add a dependency without stating why it is needed.
- Do not change files outside the scope of the task.
- Ask before deleting files, changing CI permissions or adding workflows that run on
  issues, pull_request or workflow_run events.

# Install SignalKiln

## Issue workflow: `.github/workflows/signalkiln.yml`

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
      - uses: francoomichaeltech/signalkiln@main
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

  reproduce:
    needs: evidence
    if: needs.evidence.outputs.repro-planned == 'true'
    permissions:
      contents: read
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: actions/download-artifact@v8
        with:
          name: signalkiln-repro-plan
          path: ${{ runner.temp }}/signalkiln
      - uses: francoomichaeltech/signalkiln@main
        with:
          mode: reproduce
      - uses: actions/upload-artifact@v7
        with:
          name: signalkiln-repro-result
          path: ${{ runner.temp }}/signalkiln/repro-result.json
          if-no-files-found: error

  finalize:
    needs: [evidence, reproduce]
    if: needs.reproduce.result == 'success'
    permissions:
      contents: read
      issues: write
    runs-on: ubuntu-latest
    steps:
      - uses: actions/download-artifact@v8
        with:
          name: signalkiln-repro-result
          path: ${{ runner.temp }}/signalkiln
      - uses: actions/download-artifact@v8
        with:
          name: signalkiln-repro-plan
          path: ${{ runner.temp }}/signalkiln
      - uses: francoomichaeltech/signalkiln@main
        with:
          mode: finalize
          github-token: ${{ github.token }}
```

Only `evidence` references the API-key secret. The reproduce job has no secret and no write token. Each job uploads or downloads its artifact explicitly.

## Pull request integrity workflow: `.github/workflows/signalkiln-pr.yml`

```yaml
name: SignalKiln PR

on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read

jobs:
  integrity:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: francoomichaeltech/signalkiln@main
        with:
          mode: integrity
      - uses: actions/upload-artifact@v7
        with:
          name: signalkiln-integrity
          path: ${{ runner.temp }}/signalkiln/integrity-result.json
          if-no-files-found: error
```

This job has no secrets and no write token. It never checks out or runs pull-request code outside the isolated integrity sandbox.

## Integrity report workflow: `.github/workflows/signalkiln-pr-report.yml`

```yaml
name: SignalKiln PR report

on:
  workflow_run:
    workflows: ["SignalKiln PR"]
    types: [completed]

permissions:
  actions: read
  contents: read
  pull-requests: write
  issues: write

jobs:
  report:
    runs-on: ubuntu-latest
    steps:
      - uses: francoomichaeltech/signalkiln@main
        with:
          mode: integrity-report
          github-token: ${{ github.token }}
```

PR code is never checked out or executed in the report job, which only downloads and validates the integrity artifact and posts the Card. Secret-bearing and write-token jobs do not run untrusted PR code.

## Deploying the website

The public website lives in `apps/web` and is a static Next.js export, served at https://signalkiln.vercel.app. On Vercel, import the repository and set:

- Root Directory: `apps/web`
- Install Command: `cd ../.. && pnpm install --frozen-lockfile` (the pnpm workspace installs at the repository root)
- Build Command: `pnpm build`
- Output Directory: `out`
- Node.js Version: 22 or later

`NEXT_PUBLIC_SITE_URL` defaults to `https://signalkiln.vercel.app` and feeds `metadataBase`, canonical URLs, Open Graph URLs, `sitemap.xml` and `robots.txt`.

The website reads `apps/web/data/snapshot.json` and `apps/web/data/eval.json` at build time and validates both files, so run `pnpm data:sync --repo OWNER/NAME` and commit the updated data before deploying. The build fails with the file and field name when a data file is invalid. Run `pnpm web:check` after the build to verify pages, links, fonts, metadata files and the source rules.

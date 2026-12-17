# Install SignalKiln

Add this workflow to a repository maintainer workflow:

```yaml
name: SignalKiln trusted lane

on:
  issues:
    types: [opened, edited, reopened]

permissions:
  contents: read
  issues: write

jobs:
  evidence:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - uses: francoomichaeltech/signalkiln@main
        with:
          api-key: ${{ secrets.SIGNALKILN_LLM_API_KEY }}
          github-token: ${{ github.token }}
          bot-login: github-actions[bot]
```

The trusted lane posts and updates Evidence Cards for issues. It never checks out or runs pull request code. It also skips pull requests and issues opened by bots.

Set `bot-login` to the GitHub login that owns existing Evidence Card comments when the token cannot call `GET /user`. The default fallback is `github-actions[bot]`.

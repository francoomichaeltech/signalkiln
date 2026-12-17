# SignalKiln

SignalKiln is an evidence gate for open-source inboxes. When a new issue or pull
request arrives, it extracts the claims in the contributor's text, runs
deterministic checks against the actual code, and reports for each claim what is
proven by machine evidence ("Verified"), what is disproven ("Failed"), and what
remains "Unverified" - so a maintainer reads a report grounded in evidence
instead of taking the description at face value. Language models may extract
claims or draft scripts, but only deterministic code sets a check status.

**Status: early development.** The repository is a scaffold; the trusted and
untrusted entrypoints and checks are typed placeholders.

## Model providers

SignalKiln calls any OpenAI-compatible chat completions endpoint. The default
provider is Fireworks with the `auto` router model and strict `json_schema`
responses. Configure another provider with environment variables (see
`.env.example`):

- `SIGNALKILN_LLM_BASE_URL`: the chat completions base URL, for example
  `https://host/v1`. Must be https; `http` is allowed only for `localhost` and
  `127.0.0.1`, so a self-hosted model works without opening arbitrary http
  endpoints.
- `SIGNALKILN_LLM_API_KEY`: the provider API key. `FIREWORKS_API_KEY` still
  works as a fallback, but only when the base URL is the default Fireworks
  endpoint, so a Fireworks key is never sent to another host. The key is only
  ever sent in the Authorization header and is never printed or logged.
- `SIGNALKILN_LLM_MODEL`: the model name as the provider expects it. Default
  `auto`.
- `SIGNALKILN_LLM_RESPONSE_FORMAT`: `json_schema` (the default) or
  `json_object`. Use `json_object` with providers that do not support strict
  json_schema responses; the output is validated against the same Zod schema
  either way.

Costs are taken from `usage.cost` when the provider reports it. When a
provider reports no cost, the output says "cost not reported" instead of a
number; SignalKiln never estimates a price.

## Running the checks

Requires Node.js 22 or later and pnpm. From the repository root:

    pnpm install
    pnpm typecheck
    pnpm lint
    pnpm test

To rewrite formatting:

    pnpm format

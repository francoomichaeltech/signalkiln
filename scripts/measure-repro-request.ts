import { execFileSync } from "node:child_process";
import { createReproScriptRequest } from "../packages/action/src/reproRequest.ts";
import { compactReport } from "../packages/core/src/claims.ts";
import { DEFAULT_LLM_BASE_URL, DEFAULT_LLM_MODEL } from "../packages/llm/src/config.ts";
import { createLlmClient, type FireworksFetch } from "../packages/llm/src/fireworks.ts";

interface ProviderAttempt {
  readonly maxTokensSent: number | null;
  readonly reasoningEffortSent: string | null;
  readonly responseFormatSent: unknown;
  readonly finishReason: string | null;
  readonly usage: {
    readonly promptTokens: number | null;
    readonly completionTokens: number | null;
    readonly reasoningTokens?: number | null;
  };
  readonly servedModel: string | null;
  readonly contentLength: number | null;
  readonly contentFirst300: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function numberField(source: Record<string, unknown> | null, field: string): number | null {
  const value = source?.[field];
  return typeof value === "number" ? value : null;
}

function measureAttempt(requestBody: string, responseBody: unknown): ProviderAttempt {
  const request = record(JSON.parse(requestBody) as unknown);
  const envelope = record(responseBody);
  const choices = envelope?.choices;
  const choice = Array.isArray(choices) ? record(choices[0]) : null;
  const message = record(choice?.message);
  const content = typeof message?.content === "string" ? message.content : null;
  const usage = record(envelope?.usage);
  const completionDetails = record(usage?.completion_tokens_details);
  const reasoningTokens =
    numberField(usage, "reasoning_tokens") ?? numberField(completionDetails, "reasoning_tokens");
  return {
    maxTokensSent: numberField(request, "max_tokens"),
    reasoningEffortSent:
      typeof request?.reasoning_effort === "string" ? request.reasoning_effort : null,
    responseFormatSent: request?.response_format ?? "not sent",
    finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
    usage: {
      promptTokens: numberField(usage, "prompt_tokens"),
      completionTokens: numberField(usage, "completion_tokens"),
      ...(reasoningTokens === null ? {} : { reasoningTokens }),
    },
    servedModel: typeof envelope?.model === "string" ? envelope.model : null,
    contentLength: content?.length ?? null,
    contentFirst300: content?.slice(0, 300) ?? null,
  };
}

async function main(): Promise<void> {
  const issue = JSON.parse(
    execFileSync(
      "gh",
      ["issue", "view", "4", "-R", "francoomichaeltech/signalkiln-demo", "--json", "title,body"],
      { encoding: "utf8" },
    ),
  ) as { readonly title: string; readonly body: string };
  const key = process.env.FIREWORKS_API_KEY;
  if (key === undefined || key === "") {
    console.log(
      JSON.stringify(
        {
          status: "not_run",
          issueNumber: 4,
          reportedTag: "26.10.1",
          reason: "FIREWORKS_API_KEY is not available in this environment.",
          attempts: [],
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }

  const attempts: ProviderAttempt[] = [];
  const fetchWithCapture: FireworksFetch = async (url, init) => {
    const response = await fetch(url, init);
    let responseBody: unknown = null;
    try {
      responseBody = await response.clone().json();
    } catch {
      responseBody = null;
    }
    attempts.push(measureAttempt(init.body, responseBody));
    return response;
  };
  const client = createLlmClient({
    baseUrl: DEFAULT_LLM_BASE_URL,
    apiKey: key,
    model: DEFAULT_LLM_MODEL,
    fetch: fetchWithCapture,
  });
  const request = createReproScriptRequest(compactReport(issue.body, issue.title));
  const result = await client.completeText(request);
  console.log(
    JSON.stringify(
      {
        status: result.ok ? "completed" : result.kind,
        issueNumber: 4,
        reportedTag: "26.10.1",
        attempts,
      },
      null,
      2,
    ),
  );
}

await main();

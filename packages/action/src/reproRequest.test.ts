import { REPORTED_INPUT_DELIMITER } from "@signalkiln/core/repro";
import type {
  CompleteJsonRequest,
  CompleteJsonResult,
  CompleteTextRequest,
  CompleteTextResult,
  LlmClient,
} from "@signalkiln/llm";
import { describe, expect, it, vi } from "vitest";
import {
  createReproScriptRequest,
  generateReproScript,
  MAX_REPRO_SCRIPT_ATTEMPTS,
} from "./reproRequest.ts";

function success(content: string, model: string, costUsd: number): CompleteTextResult {
  return {
    ok: true,
    content,
    model,
    finishReason: "stop",
    usage: { promptTokens: 10, completionTokens: 20, costUsd },
    latencyMs: 1,
  };
}

function truncated(model: string, costUsd: number): CompleteTextResult {
  return {
    ok: false,
    kind: "truncated",
    message: "generation truncated",
    model,
    finishReason: "length",
    usage: { promptTokens: 10, completionTokens: 20, costUsd },
  };
}

function fenced(script: string): string {
  return `\`\`\`python\n${script}\n\`\`\``;
}

function createClient(responses: ReadonlyArray<CompleteTextResult>): {
  readonly client: LlmClient;
  readonly completeText: ReturnType<
    typeof vi.fn<(request: CompleteTextRequest) => Promise<CompleteTextResult>>
  >;
} {
  const pending = [...responses];
  const completeText = vi.fn(async (_request: CompleteTextRequest): Promise<CompleteTextResult> => {
    const response = pending.shift();
    if (response === undefined) {
      throw new Error("test setup: unexpected extra generation attempt");
    }
    return response;
  });
  const client: LlmClient = {
    completeJson: async <T>(_request: CompleteJsonRequest<T>): Promise<CompleteJsonResult<T>> => {
      throw new Error("test setup: completeJson should not be called");
    },
    completeText,
  };
  return { client, completeText };
}

describe("generateReproScript", () => {
  it("accepts a valid script on the first attempt", async () => {
    const { client, completeText } = createClient([
      success(fenced('print("BUG_PRESENT")'), "model-one", 0.001),
    ]);

    const result = await generateReproScript(client, "compacted report");

    expect(result).toMatchObject({
      ok: true,
      script: 'print("BUG_PRESENT")',
      attemptsUsed: 1,
      servedModel: "model-one",
      costUsd: 0.001,
    });
    expect(completeText).toHaveBeenCalledTimes(1);
  });

  it("succeeds on attempt three after truncation and rejection without resending scripts", async () => {
    const rejectedScript = Array.from({ length: 81 }, (_, index) => `line_${index} = 1`).join("\n");
    const { client, completeText } = createClient([
      truncated("model-one", 0.001),
      success(fenced(rejectedScript), "model-two", 0.002),
      success(fenced('print("BUG_PRESENT")'), "model-three", 0.003),
    ]);

    const result = await generateReproScript(client, "compacted report");
    const secondUserMessage = completeText.mock.calls[1]?.[0].user ?? "";
    const thirdUserMessage = completeText.mock.calls[2]?.[0].user ?? "";

    expect(result).toMatchObject({
      ok: true,
      attemptsUsed: 3,
      servedModel: "model-three",
      costUsd: 0.006,
    });
    expect(secondUserMessage).toContain(
      "Your previous attempt was rejected: generation truncated.",
    );
    expect(thirdUserMessage).toContain(
      "Your previous attempt was rejected: The reproduction script is over 80 non-blank, non-comment lines.",
    );
    expect(thirdUserMessage).not.toContain(rejectedScript);
    expect(completeText).toHaveBeenCalledTimes(MAX_REPRO_SCRIPT_ATTEMPTS);
  });

  it("stops after three invalid attempts and returns the last rejection reason", async () => {
    const { client, completeText } = createClient([
      truncated("model-one", 0.001),
      success("no Python block", "model-two", 0.002),
      success(fenced("Path.home()"), "model-three", 0.003),
    ]);

    const result = await generateReproScript(client, "compacted report");

    expect(result).toMatchObject({
      ok: false,
      attemptsUsed: MAX_REPRO_SCRIPT_ATTEMPTS,
      reason: "Path.home() can access the real home directory.",
      servedModel: "model-three",
      costUsd: 0.006,
    });
    expect(completeText).toHaveBeenCalledTimes(MAX_REPRO_SCRIPT_ATTEMPTS);
  });

  it("includes the reported input in a delimited block in the request", () => {
    const request = createReproScriptRequest("compacted report", "value = 1");
    expect(request.user).toContain(REPORTED_INPUT_DELIMITER);
    expect(request.user).toContain("value = 1");
    expect(request.system).toContain("embed it in the script unchanged");

    const withoutInput = createReproScriptRequest("compacted report");
    expect(withoutInput.user).not.toContain(REPORTED_INPUT_DELIMITER);
  });

  it("retries with the verbatim rejection reason and accepts the embedded input", async () => {
    const reportedInput = `value = (
    # keep this comment
    alpha - (beta | gamma)
)`;
    const withoutComment = reportedInput
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    const embed = (input: string): string =>
      `import black\n\nreported_input = """${input}\n"""\nprint("BUG_ABSENT")`;
    const { client, completeText } = createClient([
      success(fenced(embed(withoutComment)), "model-one", 0.001),
      success(fenced(embed(reportedInput)), "model-two", 0.002),
    ]);

    const result = await generateReproScript(client, "compacted report", reportedInput);
    const firstUserMessage = completeText.mock.calls[0]?.[0].user ?? "";
    const secondUserMessage = completeText.mock.calls[1]?.[0].user ?? "";

    expect(result).toMatchObject({
      ok: true,
      attemptsUsed: 2,
      servedModel: "model-two",
      costUsd: 0.003,
    });
    expect(firstUserMessage).toContain(REPORTED_INPUT_DELIMITER);
    expect(firstUserMessage).toContain("# keep this comment");
    expect(secondUserMessage).toContain(
      "Your previous attempt was rejected: the script does not contain the reported input verbatim.",
    );
    expect(completeText).toHaveBeenCalledTimes(2);
  });
});

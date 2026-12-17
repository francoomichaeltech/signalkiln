/**
 * How the completion is constrained: strict json_schema mode, or plain
 * json_object mode for providers without strict json_schema support. In both
 * modes the parsed output is validated against the Zod schema.
 */
export type LlmResponseFormat = "json_schema" | "json_object";

/** The default provider: Fireworks with the auto router model. */
export const DEFAULT_LLM_BASE_URL = "https://api.fireworks.ai/inference/v1";
export const DEFAULT_LLM_MODEL = "auto";

export interface LlmConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly responseFormat: LlmResponseFormat;
}

export type LlmEnv = Readonly<Record<string, string | undefined>>;

function envValue(env: LlmEnv, name: string): string | null {
  const value = env[name];
  return value === undefined || value === "" ? null : value;
}

/**
 * True when the base URL is https, or http pointed at localhost or 127.0.0.1
 * so a self-hosted model works without opening every http endpoint. Pure.
 */
export function isAllowedBaseUrl(baseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") {
    return true;
  }
  return (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  );
}

/**
 * Resolves the model provider configuration from the environment:
 * SIGNALKILN_LLM_BASE_URL, SIGNALKILN_LLM_API_KEY, SIGNALKILN_LLM_MODEL and
 * SIGNALKILN_LLM_RESPONSE_FORMAT. FIREWORKS_API_KEY is a fallback only when
 * the resolved base URL is the default Fireworks URL, so a Fireworks key is
 * never sent to another host; the model defaults to auto. Throws with a
 * message that says what to do next when no key applies, the base URL is not
 * https (http is allowed only for localhost and 127.0.0.1), or the response
 * format is unknown. The API key never appears in any message. Pure.
 */
export function resolveLlmConfig(env: LlmEnv): LlmConfig {
  const baseUrl = envValue(env, "SIGNALKILN_LLM_BASE_URL") ?? DEFAULT_LLM_BASE_URL;
  if (!isAllowedBaseUrl(baseUrl)) {
    throw new Error(
      `The model provider base URL "${baseUrl}" must use https; http is allowed only for ` +
        "localhost and 127.0.0.1, so a self-hosted model stays the exception. " +
        "Fix SIGNALKILN_LLM_BASE_URL and run the command again.",
    );
  }
  const explicitKey = envValue(env, "SIGNALKILN_LLM_API_KEY");
  let apiKey: string;
  if (explicitKey !== null) {
    apiKey = explicitKey;
  } else if (baseUrl === DEFAULT_LLM_BASE_URL) {
    const fireworksKey = envValue(env, "FIREWORKS_API_KEY");
    if (fireworksKey === null) {
      throw new Error(
        "No API key for the model provider. Set SIGNALKILN_LLM_API_KEY, or FIREWORKS_API_KEY " +
          "for the default Fireworks provider, and run the command again.",
      );
    }
    apiKey = fireworksKey;
  } else {
    throw new Error(
      `The model provider base URL "${baseUrl}" is not the default Fireworks endpoint, so ` +
        "FIREWORKS_API_KEY is not sent to it. Set SIGNALKILN_LLM_API_KEY for that provider " +
        "and run the command again.",
    );
  }
  const model = envValue(env, "SIGNALKILN_LLM_MODEL") ?? DEFAULT_LLM_MODEL;
  const responseFormatValue = envValue(env, "SIGNALKILN_LLM_RESPONSE_FORMAT") ?? "json_schema";
  if (responseFormatValue !== "json_schema" && responseFormatValue !== "json_object") {
    throw new Error(
      `SIGNALKILN_LLM_RESPONSE_FORMAT must be "json_schema" or "json_object", not ` +
        `"${responseFormatValue}".`,
    );
  }
  return { baseUrl, apiKey, model, responseFormat: responseFormatValue };
}

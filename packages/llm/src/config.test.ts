import { describe, expect, it } from "vitest";
import {
  DEFAULT_LLM_BASE_URL,
  DEFAULT_LLM_MODEL,
  isAllowedBaseUrl,
  type LlmEnv,
  resolveLlmConfig,
} from "./config.ts";

function env(overrides: Record<string, string> = {}): LlmEnv {
  return overrides;
}

describe("isAllowedBaseUrl", () => {
  it("accepts https and http for localhost and 127.0.0.1 only", () => {
    expect(isAllowedBaseUrl("https://provider.example/v1")).toBe(true);
    expect(isAllowedBaseUrl("http://localhost:8000/v1")).toBe(true);
    expect(isAllowedBaseUrl("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isAllowedBaseUrl("http://provider.example/v1")).toBe(false);
    expect(isAllowedBaseUrl("http://192.168.1.5/v1")).toBe(false);
    expect(isAllowedBaseUrl("not a url")).toBe(false);
  });
});

describe("resolveLlmConfig", () => {
  it("falls back to the Fireworks defaults: base URL, model auto, json_schema", () => {
    const config = resolveLlmConfig({ FIREWORKS_API_KEY: "fw-key" });
    expect(config).toEqual({
      baseUrl: DEFAULT_LLM_BASE_URL,
      apiKey: "fw-key",
      model: DEFAULT_LLM_MODEL,
      responseFormat: "json_schema",
    });
    expect(DEFAULT_LLM_BASE_URL).toBe("https://api.fireworks.ai/inference/v1");
    expect(DEFAULT_LLM_MODEL).toBe("auto");
  });

  it("reads every SIGNALKILN_LLM_* variable", () => {
    const config = resolveLlmConfig({
      SIGNALKILN_LLM_BASE_URL: "https://llm.example/v1",
      SIGNALKILN_LLM_API_KEY: "llm-key",
      SIGNALKILN_LLM_MODEL: "some-model",
      SIGNALKILN_LLM_RESPONSE_FORMAT: "json_object",
    });
    expect(config).toEqual({
      baseUrl: "https://llm.example/v1",
      apiKey: "llm-key",
      model: "some-model",
      responseFormat: "json_object",
    });
  });

  it("prefers SIGNALKILN_LLM_API_KEY over FIREWORKS_API_KEY", () => {
    const config = resolveLlmConfig({
      SIGNALKILN_LLM_API_KEY: "llm-key",
      FIREWORKS_API_KEY: "fw-key",
    });
    expect(config.apiKey).toBe("llm-key");
  });

  it("never sends FIREWORKS_API_KEY to a custom base URL", () => {
    expect(() =>
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: "https://llm.example/v1",
        FIREWORKS_API_KEY: "fw-key",
      }),
    ).toThrow(/Set SIGNALKILN_LLM_API_KEY for that provider/);
    // An empty SIGNALKILN_LLM_API_KEY counts as unset, so the fallback still
    // does not apply to another host.
    expect(() =>
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: "https://llm.example/v1",
        SIGNALKILN_LLM_API_KEY: "",
        FIREWORKS_API_KEY: "fw-key",
      }),
    ).toThrow(/Set SIGNALKILN_LLM_API_KEY for that provider/);
    // The error never echoes the key.
    try {
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: "https://llm.example/v1",
        FIREWORKS_API_KEY: "fw-secret-value",
      });
      expect.unreachable("expected resolveLlmConfig to throw");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain("FIREWORKS_API_KEY is not sent to it");
      expect(message).not.toContain("fw-secret-value");
    }
  });

  it("uses FIREWORKS_API_KEY with the default Fireworks URL", () => {
    expect(resolveLlmConfig({ FIREWORKS_API_KEY: "fw-key" })).toEqual({
      baseUrl: DEFAULT_LLM_BASE_URL,
      apiKey: "fw-key",
      model: DEFAULT_LLM_MODEL,
      responseFormat: "json_schema",
    });
    // Setting the default URL explicitly still counts as the default endpoint.
    expect(
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: DEFAULT_LLM_BASE_URL,
        FIREWORKS_API_KEY: "fw-key",
      }).apiKey,
    ).toBe("fw-key");
  });

  it("uses SIGNALKILN_LLM_API_KEY with a custom base URL", () => {
    expect(
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: "https://llm.example/v1",
        SIGNALKILN_LLM_API_KEY: "llm-key",
      }),
    ).toEqual({
      baseUrl: "https://llm.example/v1",
      apiKey: "llm-key",
      model: DEFAULT_LLM_MODEL,
      responseFormat: "json_schema",
    });
  });

  it("treats an empty variable as unset", () => {
    expect(() => resolveLlmConfig({ SIGNALKILN_LLM_API_KEY: "", FIREWORKS_API_KEY: "" })).toThrow(
      /No API key for the model provider/,
    );
    const config = resolveLlmConfig({ SIGNALKILN_LLM_MODEL: "", FIREWORKS_API_KEY: "fw-key" });
    expect(config.model).toBe("auto");
  });

  it("throws without a key, and the message never contains a key", () => {
    expect(() => resolveLlmConfig(env())).toThrow(
      /Set SIGNALKILN_LLM_API_KEY, or FIREWORKS_API_KEY/,
    );
    let message = "";
    try {
      resolveLlmConfig({
        SIGNALKILN_LLM_API_KEY: "secret-value",
        SIGNALKILN_LLM_BASE_URL: "http://remote.example/v1",
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("https");
    expect(message).not.toContain("secret-value");
  });

  it("rejects a base URL that is not https and not localhost http", () => {
    expect(() =>
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: "http://remote.example/v1",
        SIGNALKILN_LLM_API_KEY: "k",
      }),
    ).toThrow(/must use https/);
    expect(() =>
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: "ftp://provider.example",
        SIGNALKILN_LLM_API_KEY: "k",
      }),
    ).toThrow(/must use https/);
    // Localhost http stays allowed so a self-hosted model works.
    expect(
      resolveLlmConfig({
        SIGNALKILN_LLM_BASE_URL: "http://127.0.0.1:8000/v1",
        SIGNALKILN_LLM_API_KEY: "k",
      }).baseUrl,
    ).toBe("http://127.0.0.1:8000/v1");
  });

  it("rejects an unknown response format", () => {
    expect(() =>
      resolveLlmConfig({
        SIGNALKILN_LLM_RESPONSE_FORMAT: "yaml",
        SIGNALKILN_LLM_API_KEY: "k",
      }),
    ).toThrow(/SIGNALKILN_LLM_RESPONSE_FORMAT must be "json_schema" or "json_object"/);
  });
});

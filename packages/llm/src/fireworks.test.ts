import { describe, expect, it } from "vitest";
import { createFireworksClient } from "./fireworks.ts";

describe("createFireworksClient", () => {
  it("throws a clear not-implemented error instead of making network calls", () => {
    expect(() => createFireworksClient({ apiKey: "unused-test-key" })).toThrow(
      /not implemented yet/,
    );
  });
});

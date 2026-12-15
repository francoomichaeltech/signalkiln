import { describe, expect, it } from "vitest";
import { run } from "./trusted.ts";

describe("trusted run", () => {
  it("throws a clear not-implemented error", async () => {
    await expect(run({ repository: "owner/repo", issueNumber: 1 })).rejects.toThrow(
      /not implemented yet/,
    );
  });
});

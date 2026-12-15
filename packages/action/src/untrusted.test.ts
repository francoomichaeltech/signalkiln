import { describe, expect, it } from "vitest";
import { run } from "./untrusted.ts";

describe("untrusted run", () => {
  it("throws a clear not-implemented error", async () => {
    await expect(run({ repository: "owner/repo", issueNumber: 1 })).rejects.toThrow(
      /not implemented yet/,
    );
  });
});

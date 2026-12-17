import { describe, expect, it } from "vitest";
import { buildReproDockerArgs, lastNonEmptyLine, runRepro } from "./repro.ts";

describe("reproduction Docker runner", () => {
  it("uses network none, memory limit and a read-only script mount", () => {
    const args = buildReproDockerArgs("/tmp/work", "/w/.sk-repro-reported", "/w/reported");
    expect(args).toContain("none");
    expect(args).toContain("--network");
    expect(args).toContain("2g");
    expect(args).toContain("--memory");
    expect(args.join(" ")).toContain("ro=true");
  });

  it("does not run without Docker", async () => {
    const result = await runRepro({
      repoDir: "/tmp/repo",
      reportedTag: "v1",
      headRef: "HEAD",
      script: "print('BUG_PRESENT')",
      dockerAvailableCheck: async () => false,
    });
    expect(result.reason).toBe("no sandbox available");
    expect(result.reported.exitCode).toBeNull();
  });

  it("uses the last non-empty output line after trailing blanks", () => {
    expect(lastNonEmptyLine("working\nBUG_PRESENT\n  \n\t\n")).toBe("BUG_PRESENT");
  });
});

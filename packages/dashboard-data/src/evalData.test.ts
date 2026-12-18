import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildEvalData } from "./evalData.ts";

// The tests read the real committed result files, the same ones eval/README.md
// reports on, so the dashboard sees exactly what the docs see.

const RESULTS_DIR = fileURLToPath(new URL("../../../eval/results", import.meta.url));

const readText = (path: string) => readFile(path, "utf8");

const listDir = (directory: string) => readdir(directory);

describe("buildEvalData", () => {
  it("reads every committed run with its metrics and misses as recorded", async () => {
    const evalData = await buildEvalData({
      resultsDir: RESULTS_DIR,
      readText,
      listDir,
      generatedAt: "2026-12-18T12:00:00Z",
    });

    expect(evalData.generatedAt).toBe("2026-12-18T12:00:00Z");

    // Both duplicate runs: model (rrf) and no-model (bm25), 2026-12-16.
    expect(evalData.duplicates.runs.map((run) => run.file)).toEqual([
      "dupes-2026-12-16-model-all.json",
      "dupes-2026-12-16-no-model-all.json",
    ]);
    const modelRun = evalData.duplicates.runs[0];
    expect(modelRun?.retrieval).toBe("rrf");
    expect(modelRun?.repos).toEqual([
      "prettier/prettier",
      "psf/black",
      "pypa/pip",
      "python-poetry/poetry",
      "vitejs/vite",
    ]);
    expect(modelRun?.precision).toBeCloseTo(0.56, 10);
    expect(modelRun?.clusterPrecision).toBeCloseTo(0.72, 10);
    expect(modelRun?.recallAt10).toBeCloseTo(0.5853658536585366, 10);
    expect(modelRun?.counts).toMatchObject({
      eligible: 123,
      flagged: 25,
      correct: 14,
      clusterCorrect: 18,
      falsePositives: 5,
    });
    expect(modelRun?.costUsd).toBeCloseTo(1.3835540299999987, 9);
    expect(modelRun?.misses.falsePositiveNumbers).toContain(5099);
    expect(modelRun?.misses.wrongOriginals).toHaveLength(6);
    expect(
      modelRun?.misses.unverifiedPositives.some(
        (miss) => miss.number === 10870 && miss.reasonCode === "quotes-do-not-match",
      ),
    ).toBe(true);
    const noModelRun = evalData.duplicates.runs[1];
    expect(noModelRun?.retrieval).toBe("bm25");
    expect(noModelRun?.precision).toBeNull();

    // All three already-fixed runs, sorted by date.
    expect(evalData.alreadyFixed.runs.map((run) => run.file)).toEqual([
      "fixed-2026-12-16-model.json",
      "fixed-2026-12-16-no-model.json",
      "fixed-2026-12-17-model.json",
    ]);
    const fixedModelRun = evalData.alreadyFixed.runs[0];
    expect(fixedModelRun?.repo).toBe("psf/black");
    expect(fixedModelRun?.precision).toBeCloseTo(0.9333333333333333, 10);
    expect(fixedModelRun?.recall).toBeCloseTo(0.56, 10);
    expect(fixedModelRun?.counts).toMatchObject({
      positives: 25,
      negatives: 25,
      flagged: 15,
      correctFlags: 14,
      falseFlags: 1,
      truncatedCalls: 3,
    });
    expect(fixedModelRun?.costUsd).toBeCloseTo(0.492759605, 9);
    expect(fixedModelRun?.misses.positives).toContainEqual({
      number: 4980,
      reasonCode: "model-error",
    });
    expect(fixedModelRun?.misses.falseFlagNumbers).toEqual([4731]);
  });

  it("fails with a clear message when the result files are missing", async () => {
    await expect(
      buildEvalData({
        resultsDir: "/nonexistent-results",
        readText,
        listDir,
        generatedAt: "2026-12-18T12:00:00Z",
      }),
    ).rejects.toThrow(/eval result|results/);
  });
});

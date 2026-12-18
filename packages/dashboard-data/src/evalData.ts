import { z } from "zod";

// Reads the committed eval result files that eval/README.md reports on and
// turns them into eval.json for the dashboard. Nothing is recomputed: every
// number is the one recorded in the results file. No eval is rerun.

const truncatedCallSchema = z.object({
  number: z.number().int(),
  completionTokens: z.number(),
  maxTokens: z.number(),
});

const fixedMetricsSchema = z.object({
  positives: z.number(),
  negatives: z.number(),
  candidateHits: z.number(),
  candidateHitRate: z.number(),
  flagged: z.number(),
  correctFlags: z.number(),
  // Null when nothing was flagged, recorded as n/a in eval/README.md.
  precision: z.number().nullable(),
  recall: z.number(),
  labelCorrect: z.number(),
  labelChecked: z.number(),
  falseFlags: z.number(),
  falseFlagNumbers: z.array(z.number().int()),
  truncatedCalls: z.array(truncatedCallSchema),
  costUsd: z.number(),
});

const fixedIssueSchema = z.object({
  number: z.number().int(),
  role: z.enum(["positive", "negative"]),
  correct: z.boolean(),
  reasonCode: z.string().nullable(),
});

const fixedRunFileSchema = z.object({
  date: z.string().min(1),
  mode: z.string().min(1),
  repo: z.string().min(1),
  sample: z.number(),
  seed: z.number(),
  metrics: fixedMetricsSchema,
  issues: z.array(fixedIssueSchema),
});

const dupesMetricsSchema = z.object({
  positives: z.number(),
  negatives: z.number(),
  eligible: z.number(),
  recallAt5: z.number(),
  recallAt10: z.number(),
  recallAt20: z.number(),
  flagged: z.number(),
  correct: z.number(),
  precision: z.number().nullable(),
  clusterCorrect: z.number(),
  clusterPrecision: z.number().nullable(),
  falsePositives: z.number(),
  falsePositiveNumbers: z.array(z.number().int()),
  truncatedCalls: z.array(truncatedCallSchema),
  costUsd: z.number(),
});

const wrongOriginalSchema = z.object({
  number: z.number().int(),
  flaggedDuplicateOf: z.number().int(),
  groundTruth: z.number().int(),
  sameCluster: z.boolean(),
});

const dupesIssueSchema = z.object({
  number: z.number().int(),
  role: z.enum(["positive", "negative"]),
  correct: z.boolean(),
  reasonCode: z.string().nullable(),
});

const dupesRunFileSchema = z.object({
  date: z.string().min(1),
  mode: z.string().min(1),
  retrieval: z.string().min(1),
  pooled: dupesMetricsSchema,
  repos: z.array(
    z.object({
      repo: z.string().min(1),
      metrics: dupesMetricsSchema,
      wrongOriginals: z.array(wrongOriginalSchema).default([]),
      issues: z.array(dupesIssueSchema),
    }),
  ),
});

export interface FixedEvalRun {
  readonly file: string;
  readonly date: string;
  readonly mode: string;
  readonly repo: string;
  readonly sample: number;
  readonly seed: number;
  readonly precision: number | null;
  readonly recall: number;
  readonly counts: {
    readonly positives: number;
    readonly negatives: number;
    readonly flagged: number;
    readonly correctFlags: number;
    readonly falseFlags: number;
    readonly labelCorrect: number;
    readonly labelChecked: number;
    readonly candidateHits: number;
    readonly candidateHitRate: number;
    readonly truncatedCalls: number;
  };
  readonly costUsd: number;
  readonly misses: {
    /** Positives that were not verified, with the reason code as recorded. */
    readonly positives: ReadonlyArray<{
      readonly number: number;
      readonly reasonCode: string | null;
    }>;
    readonly falseFlagNumbers: ReadonlyArray<number>;
    readonly truncatedCalls: ReadonlyArray<{ readonly number: number }>;
  };
}

export interface DupesEvalRun {
  readonly file: string;
  readonly date: string;
  readonly mode: string;
  readonly retrieval: string;
  /** The repositories the run replayed, as recorded. */
  readonly repos: ReadonlyArray<string>;
  readonly precision: number | null;
  readonly clusterPrecision: number | null;
  readonly recallAt5: number;
  readonly recallAt10: number;
  readonly recallAt20: number;
  readonly counts: {
    readonly positives: number;
    readonly negatives: number;
    readonly eligible: number;
    readonly flagged: number;
    readonly correct: number;
    readonly clusterCorrect: number;
    readonly falsePositives: number;
    readonly truncatedCalls: number;
  };
  readonly costUsd: number;
  readonly misses: {
    /** Issues flagged as duplicates of the wrong original, as recorded. */
    readonly wrongOriginals: ReadonlyArray<z.output<typeof wrongOriginalSchema>>;
    /** Flags on issues maintainers did not mark as duplicates. */
    readonly falsePositiveNumbers: ReadonlyArray<number>;
    /** Positives that stayed unverified, with the reason code as recorded. */
    readonly unverifiedPositives: ReadonlyArray<{
      readonly number: number;
      readonly reasonCode: string | null;
    }>;
  };
}

export interface EvalData {
  readonly generatedAt: string;
  readonly duplicates: { readonly runs: ReadonlyArray<DupesEvalRun> };
  readonly alreadyFixed: { readonly runs: ReadonlyArray<FixedEvalRun> };
}

export type ReadText = (path: string) => Promise<string>;
export type ListDir = (directory: string) => Promise<ReadonlyArray<string>>;

export interface EvalDataInput {
  /** The directory holding the committed result files, eval/results. */
  readonly resultsDir: string;
  readonly readText: ReadText;
  readonly listDir: ListDir;
  readonly generatedAt: string;
}

async function readJson(input: EvalDataInput, file: string): Promise<unknown> {
  let text: string;
  try {
    text = await input.readText(`${input.resultsDir}/${file}`);
  } catch (error) {
    throw new Error(
      `Could not read the eval result file ${file}: ${error instanceof Error ? error.message : String(error)}. It must stay committed under eval/results.`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`The eval result file ${file} is not valid JSON. Restore it from git history.`);
  }
}

function fixedRunFromFile(file: string, data: z.output<typeof fixedRunFileSchema>): FixedEvalRun {
  const metrics = data.metrics;
  return {
    file,
    date: data.date,
    mode: data.mode,
    repo: data.repo,
    sample: data.sample,
    seed: data.seed,
    precision: metrics.precision,
    recall: metrics.recall,
    counts: {
      positives: metrics.positives,
      negatives: metrics.negatives,
      flagged: metrics.flagged,
      correctFlags: metrics.correctFlags,
      falseFlags: metrics.falseFlags,
      labelCorrect: metrics.labelCorrect,
      labelChecked: metrics.labelChecked,
      candidateHits: metrics.candidateHits,
      candidateHitRate: metrics.candidateHitRate,
      truncatedCalls: metrics.truncatedCalls.length,
    },
    costUsd: metrics.costUsd,
    misses: {
      positives: data.issues
        .filter((issue) => issue.role === "positive" && !issue.correct)
        .map((issue) => ({ number: issue.number, reasonCode: issue.reasonCode })),
      falseFlagNumbers: metrics.falseFlagNumbers,
      truncatedCalls: metrics.truncatedCalls.map((call) => ({ number: call.number })),
    },
  };
}

function dupesRunFromFile(file: string, data: z.output<typeof dupesRunFileSchema>): DupesEvalRun {
  const pooled = data.pooled;
  const unverifiedPositives = data.repos.flatMap((repo) =>
    repo.issues
      .filter((issue) => issue.role === "positive" && !issue.correct)
      .map((issue) => ({ number: issue.number, reasonCode: issue.reasonCode })),
  );
  return {
    file,
    date: data.date,
    mode: data.mode,
    retrieval: data.retrieval,
    repos: data.repos.map((repo) => repo.repo),
    precision: pooled.precision,
    clusterPrecision: pooled.clusterPrecision,
    recallAt5: pooled.recallAt5,
    recallAt10: pooled.recallAt10,
    recallAt20: pooled.recallAt20,
    counts: {
      positives: pooled.positives,
      negatives: pooled.negatives,
      eligible: pooled.eligible,
      flagged: pooled.flagged,
      correct: pooled.correct,
      clusterCorrect: pooled.clusterCorrect,
      falsePositives: pooled.falsePositives,
      truncatedCalls: pooled.truncatedCalls.length,
    },
    costUsd: pooled.costUsd,
    misses: {
      wrongOriginals: data.repos.flatMap((repo) => repo.wrongOriginals),
      falsePositiveNumbers: pooled.falsePositiveNumbers,
      unverifiedPositives,
    },
  };
}

async function runsForPrefix(
  input: EvalDataInput,
  prefix: "dupes-" | "fixed-",
): Promise<{ readonly files: ReadonlyArray<string> }> {
  let names: ReadonlyArray<string>;
  try {
    names = await input.listDir(input.resultsDir);
  } catch (error) {
    throw new Error(
      `Could not list the eval result directory ${input.resultsDir}: ${error instanceof Error ? error.message : String(error)}. The directory must stay committed.`,
    );
  }
  return {
    files: names.filter((name) => name.startsWith(prefix) && name.endsWith(".json")).sort(),
  };
}

/**
 * Builds eval.json from the committed results files: every dupes-*.json and
 * fixed-*.json run under eval/results, with the metrics and misses exactly as
 * recorded. Pure apart from the injected readers.
 */
export async function buildEvalData(input: EvalDataInput): Promise<EvalData> {
  const dupesFiles = await runsForPrefix(input, "dupes-");
  const fixedFiles = await runsForPrefix(input, "fixed-");
  if (dupesFiles.files.length === 0 || fixedFiles.files.length === 0) {
    throw new Error(
      `No eval result files were found in ${input.resultsDir}; both dupes-*.json and fixed-*.json are required. They must stay committed.`,
    );
  }
  const duplicates: DupesEvalRun[] = [];
  for (const file of dupesFiles.files) {
    const parsed = dupesRunFileSchema.safeParse(await readJson(input, file));
    if (!parsed.success) {
      const firstIssue = parsed.error.issues.at(0);
      throw new Error(
        `The duplicate eval result file ${file} does not match the expected shape: ${firstIssue?.path.join(".") ?? ""} ${firstIssue?.message ?? "schema mismatch"}. Restore it from git history.`,
      );
    }
    duplicates.push(dupesRunFromFile(file, parsed.data));
  }
  const alreadyFixed: FixedEvalRun[] = [];
  for (const file of fixedFiles.files) {
    const parsed = fixedRunFileSchema.safeParse(await readJson(input, file));
    if (!parsed.success) {
      const firstIssue = parsed.error.issues.at(0);
      throw new Error(
        `The already-fixed eval result file ${file} does not match the expected shape: ${firstIssue?.path.join(".") ?? ""} ${firstIssue?.message ?? "schema mismatch"}. Restore it from git history.`,
      );
    }
    alreadyFixed.push(fixedRunFromFile(file, parsed.data));
  }
  duplicates.sort((left, right) => left.date.localeCompare(right.date));
  alreadyFixed.sort((left, right) => left.date.localeCompare(right.date));
  return {
    generatedAt: input.generatedAt,
    duplicates: { runs: duplicates },
    alreadyFixed: { runs: alreadyFixed },
  };
}

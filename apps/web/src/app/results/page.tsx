import type { Metadata } from "next";
import Band from "@/components/Band";
import { KNOWN_LIMITS } from "@/lib/content";
import { type DupesRun, evalData, type FixedRun, snapshot } from "@/lib/data";
import { costByModel } from "@/lib/records";
import styles from "./Results.module.css";

export const metadata: Metadata = {
  title: "Results",
  description:
    "Already-fixed and duplicate replay results on real repositories, reported as measured, including misses.",
  alternates: { canonical: "/results" },
  openGraph: {
    title: "SignalKiln results",
    description:
      "Already-fixed and duplicate replay results on real repositories, reported as measured, including misses.",
    type: "website",
  },
};

function runLabel(run: { readonly date: string; readonly mode: string }): string {
  return `${run.date} · ${run.mode}`;
}

function rate(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(3);
}

function money(costUsd: number): string {
  return `$${costUsd.toFixed(2)}`;
}

function fixedPrecisionCell(run: FixedRun): string {
  if (run.precision === null) {
    return "n/a";
  }
  return `${run.precision.toFixed(3)} (${run.counts.correctFlags} of ${run.counts.flagged})`;
}

function fixedFalseFlags(run: FixedRun): string {
  const numbers = run.misses.falseFlagNumbers;
  return numbers.length === 0
    ? `${run.counts.falseFlags}`
    : `${run.counts.falseFlags} (No. ${numbers.join(", ")})`;
}

function dupesPrecisionCell(run: DupesRun): string {
  if (run.precision === null) {
    return "n/a";
  }
  return `${run.precision.toFixed(3)} (${run.counts.correct} of ${run.counts.flagged})`;
}

function dupesClusterCell(run: DupesRun): string {
  if (run.clusterPrecision === null) {
    return "n/a";
  }
  return `${run.clusterPrecision.toFixed(3)} (${run.counts.clusterCorrect} of ${run.counts.flagged})`;
}

function dupesFalsePositives(run: DupesRun): string {
  const numbers = run.misses.falsePositiveNumbers;
  return numbers.length === 0
    ? `${run.counts.falsePositives}`
    : `${run.counts.falsePositives} (No. ${numbers.join(", ")})`;
}

export default function ResultsPage() {
  const fixedRuns = evalData.alreadyFixed.runs;
  const dupesRuns = evalData.duplicates.runs;
  const modelCosts = costByModel(snapshot.records);
  const totalCost = modelCosts.reduce((total, row) => total + (row.cost ?? 0), 0);

  return (
    <>
      <Band>
        <div className={`section ${styles.head}`}>
          <h1 className={styles.title}>Results</h1>
          <p className={styles.lede}>
            Each check is replayed against closed items from public repositories and compared with
            what the maintainers decided. Numbers are reported as measured, including misses.
          </p>
        </div>
      </Band>

      <Band>
        <div className="section">
          <div className={styles.blockHeading}>
            <h2 className={styles.blockTitle}>Already fixed</h2>
            <p className={styles.blockLede}>
              psf/black, 25 positives and 25 negatives, seed 42. Each issue is replayed 24 hours
              after its fix, expecting that commit, and 24 hours before it, expecting none.
            </p>
          </div>
          <div className="tableWrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  {fixedRuns.map((run) => (
                    <th key={run.file} scope="col">
                      {runLabel(run)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Fix among the candidates</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>
                      {run.counts.candidateHits} of {run.counts.positives}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Flags</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>{run.counts.flagged}</td>
                  ))}
                </tr>
                <tr>
                  <td>Precision</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>{fixedPrecisionCell(run)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Recall</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>{run.recall.toFixed(3)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Correct release label</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>
                      {run.counts.labelCorrect} of {run.counts.labelChecked}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>False flags</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>{fixedFalseFlags(run)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Truncated calls</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>{run.counts.truncatedCalls}</td>
                  ))}
                </tr>
                <tr>
                  <td>Model cost</td>
                  {fixedRuns.map((run) => (
                    <td key={run.file}>{money(run.costUsd)}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <p className={`sub ${styles.tableNote}`}>
            Meets the 0.8 precision target on a small sample from one repository whose rules were
            tuned on it. The second run allowed word variants in fix quotes; it did not change
            precision or recall.
          </p>
        </div>
      </Band>

      <Band>
        <div className="section">
          <div className={styles.blockHeading}>
            <h2 className={styles.blockTitle}>Duplicates</h2>
            <p className={styles.blockLede}>
              psf/black, pypa/pip, python-poetry/poetry, prettier/prettier, and vitejs/vite. Ground
              truth is the maintainer&apos;s own duplicate mark.
            </p>
          </div>
          <div className="tableWrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  {dupesRuns.map((run) => (
                    <th key={run.file} scope="col">
                      {runLabel(run)} · {run.retrieval}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Eligible pairs</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{run.counts.eligible}</td>
                  ))}
                </tr>
                <tr>
                  <td>Flags</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{run.counts.flagged}</td>
                  ))}
                </tr>
                <tr>
                  <td>Exact original found (strict precision)</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{dupesPrecisionCell(run)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Same duplicate cluster (cluster precision)</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{dupesClusterCell(run)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Recall@5</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{rate(run.recallAt5)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Recall@10</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{rate(run.recallAt10)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Recall@20</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{rate(run.recallAt20)}</td>
                  ))}
                </tr>
                <tr>
                  <td>False positives</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{dupesFalsePositives(run)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Truncated calls</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{run.counts.truncatedCalls}</td>
                  ))}
                </tr>
                <tr>
                  <td>Model cost</td>
                  {dupesRuns.map((run) => (
                    <td key={run.file}>{money(run.costUsd)}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <p className={`sub ${styles.tableNote}`}>
            Below the 0.8 target. Every miss is listed in eval/README.md.
          </p>
        </div>
      </Band>

      <Band>
        <div className={`section grid`}>
          <div className="span6">
            <div className={styles.blockHeading}>
              <h2 className={styles.blockTitle}>Cost by model</h2>
              <p className={styles.blockLede}>
                From the demo cards. Each card shows the model that served each check and the cost
                the provider reported.
              </p>
            </div>
            <div className="tableWrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Model</th>
                    <th scope="col" className="num">
                      Cost
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {modelCosts.map((row) => (
                    <tr key={row.model}>
                      <td className="mono">{row.model}</td>
                      <td className="num">
                        {row.cost === null ? "cost not reported" : `$${row.cost.toFixed(4)}`}
                      </td>
                    </tr>
                  ))}
                  <tr>
                    <td>Total</td>
                    <td className="num">${totalCost.toFixed(4)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div className="span6">
            <div className={styles.blockHeading}>
              <h2 className={styles.blockTitle}>Known limits</h2>
            </div>
            <ul className={styles.limits}>
              {KNOWN_LIMITS.map((limit) => (
                <li key={limit}>
                  <span className={styles.limitMark} aria-hidden="true" />
                  {limit}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Band>
    </>
  );
}

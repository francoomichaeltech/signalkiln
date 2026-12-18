import type { EvidenceCardRecord } from "@signalkiln/core/cardRecord";
import { checkTitle, costText, modelText, recordTitle } from "@/lib/records";
import styles from "./ProductShot.module.css";
import Status from "./Status";

/**
 * The home page product shot: a GitHub-style issue frame rendering the real
 * Evidence Card record, with the model and cost per row from the record.
 */
export default function ProductShot({ record }: { readonly record: EvidenceCardRecord }) {
  const [owner, repo] = record.repository.split("/", 2);
  const isIssue = record.kind === "issue";

  return (
    <figure className={styles.figure} aria-label="An Evidence Card on a GitHub issue">
      <div className={styles.crumbs}>
        <span>{owner}</span>/<b>{repo}</b>
        <span>·</span>
        <span>{isIssue ? "Issues" : "Pull requests"}</span>
        <span>·</span>
        <span>#{record.number}</span>
      </div>
      <div className={styles.issue}>
        <h3 className={styles.issueTitle}>
          {recordTitle(record)} <span>#{record.number}</span>
        </h3>
        <div className={styles.issueMeta}>
          <span className={styles.open}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.8" />
              <circle cx="8" cy="8" r="1.6" fill="currentColor" />
            </svg>
            Open
          </span>
          {isIssue && record.number === 7 ? <span>Replay of psf/black issue 3925</span> : null}
          {record.labels.map((label) => (
            <span key={label} className="chip">
              {label}
            </span>
          ))}
        </div>
        <div className={styles.comment}>
          <div className={styles.commentHead}>
            <b>github-actions</b>
            <span className={styles.botLabel}>bot</span>
            <span>commented</span>
          </div>
          <div className={styles.commentBody}>
            <h4 className={styles.cardTitle}>
              Evidence card for {isIssue ? "issue" : "pull request"} #{record.number}
            </h4>
            {record.checks.map((check) => (
              <div key={check.id} className={styles.row}>
                <b className={styles.rowName}>{checkTitle(check.id)}</b>
                <Status status={check.status} />
                <span className={styles.rowEvidence}>
                  {check.evidence
                    .map((entry) =>
                      entry.quote === null ? entry.text : `${entry.quote}: ${entry.text}`,
                    )
                    .join(" ")}
                </span>
                <span className={styles.rowMeta}>
                  {modelText(check.servedModel)} · {costText(check.servedModel, check.costUsd)}
                </span>
              </div>
            ))}
          </div>
          <div className={styles.commentFoot}>
            SignalKiln reports evidence only. It never closes, approves or merges anything.
          </div>
        </div>
      </div>
    </figure>
  );
}

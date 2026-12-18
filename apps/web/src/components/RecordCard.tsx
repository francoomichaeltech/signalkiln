import type { CardRecordCheck, EvidenceCardRecord } from "@signalkiln/core/cardRecord";
import {
  checkTitle,
  costText,
  forkSourceOf,
  isConstructedDemo,
  modelText,
  recordTitle,
} from "@/lib/records";
import SiteLink from "./Link";
import styles from "./RecordCard.module.css";
import Status from "./Status";

type EvidenceEntry = CardRecordCheck["evidence"][number];
type EvidenceLink = NonNullable<EvidenceEntry["link"]>;

/** The ref file links point at: the reported tag when the record names one. */
function recordRef(record: EvidenceCardRecord): string {
  for (const check of record.checks) {
    for (const entry of check.evidence) {
      if (entry.link?.kind === "tree") {
        return entry.link.tag;
      }
    }
  }
  return "HEAD";
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function evidenceHref(record: EvidenceCardRecord, link: EvidenceLink, ref: string): string {
  const repoUrl = `https://github.com/${record.repository}`;
  switch (link.kind) {
    case "file":
      return `${repoUrl}/blob/${encodeURIComponent(ref)}/${encodePath(link.path)}${
        link.line === null ? "" : `#L${link.line}`
      }`;
    case "commit":
      return `${repoUrl}/commit/${link.sha}`;
    case "issue":
      return `${repoUrl}/issues/${link.number}`;
    case "tree":
      return `${repoUrl}/tree/${encodeURIComponent(link.tag)}`;
  }
}

function linkText(link: EvidenceLink): string {
  switch (link.kind) {
    case "file":
      return link.line === null ? link.path : `${link.path}:${link.line}`;
    case "commit":
      return link.sha.slice(0, 7);
    case "issue":
      return `#${link.number}`;
    case "tree":
      return link.tag;
  }
}

/**
 * The full Evidence Card for one record: summary, every check with its
 * evidence links, model, cost, attempts when present, and the raw JSON in a
 * disclosure. Shared by the demo drawer and the /demo/[number] page.
 */
export default function RecordCard({
  record,
  titleId = "record-title",
}: {
  readonly record: EvidenceCardRecord;
  readonly titleId?: string;
}) {
  const ref = recordRef(record);
  const demo = isConstructedDemo(record);
  const fork = forkSourceOf(record);
  const kindLabel = record.kind === "issue" ? "Issue" : "Pull request";
  const repoUrl = `https://github.com/${record.repository}`;
  const itemUrl =
    record.url ?? `${repoUrl}/${record.kind === "issue" ? "issues" : "pull"}/${record.number}`;

  return (
    <article className={styles.card}>
      <div className={styles.top}>
        <div className="sub">
          {kindLabel} #{record.number}
          {demo ? " · constructed demo" : ""}
          {fork === null ? "" : ` · from fork ${fork}`}
        </div>
        <h2 id={titleId} className={styles.title}>
          {recordTitle(record)}
        </h2>
      </div>
      <div className={styles.metaRow}>
        {record.labels.map((label) => (
          <span key={label} className="chip">
            {label}
          </span>
        ))}
        <SiteLink className="link" href={itemUrl}>
          Open on GitHub
        </SiteLink>
      </div>
      <div className={styles.summary}>{record.summary}</div>
      <div className={styles.checks}>
        {record.checks.map((check) => (
          <div key={check.id} className={styles.check}>
            <div>
              <h3 className={styles.checkTitle}>{checkTitle(check.id)}</h3>
              <Status status={check.status} />
            </div>
            <ul className={styles.evidence}>
              {check.evidence.map((entry) => (
                <li key={`${check.id}-${entry.quote ?? ""}-${entry.text}`}>
                  {entry.quote === null ? null : (
                    <>
                      <code>{entry.quote}</code>{" "}
                    </>
                  )}
                  {entry.text}
                  {entry.link === null ? null : (
                    <>
                      {" "}
                      <SiteLink className="link" href={evidenceHref(record, entry.link, ref)}>
                        {linkText(entry.link)}
                      </SiteLink>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <div className={styles.attr}>
              <div>{modelText(check.servedModel)}</div>
              <div>{costText(check.servedModel, check.costUsd)}</div>
              {typeof check.attemptsUsed === "number" ? (
                <div>
                  {check.attemptsUsed} {check.attemptsUsed === 1 ? "attempt" : "attempts"}
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>
      <details className={styles.raw}>
        <summary>Card record (JSON)</summary>
        <pre>{JSON.stringify(record, null, 2)}</pre>
      </details>
      <p className={`sub ${styles.note}`}>
        SignalKiln reports evidence only. It never closes, approves, or merges anything.
      </p>
    </article>
  );
}

import type { Metadata } from "next";
import Band from "@/components/Band";
import CopyButton from "@/components/CopyButton";
import HomeTabs, { type HomeTab } from "@/components/HomeTabs";
import SiteLink from "@/components/Link";
import ProductShot from "@/components/ProductShot";
import {
  CHECK_FEATURES,
  type CheckIcon,
  FAQ,
  INSTALL_USES,
  QUOTES,
  REPOSITORY_URL,
  SECURITY_STATEMENTS,
  STEPS,
} from "@/lib/content";
import { evalData, snapshot } from "@/lib/data";
import {
  alreadyFixedProof,
  askBackProof,
  claimCheckProof,
  integrityCountsOf,
  productShotRecord,
  reproductionProof,
} from "@/lib/records";
import styles from "./Home.module.css";

const HOME_DESCRIPTION =
  "SignalKiln verifies the claims in each new report against your repository, reproduces the bug in a sandbox, and posts one Evidence Card that shows what is proven and what is not.";

export const metadata: Metadata = {
  title: "SignalKiln: evidence for every issue and pull request",
  description: HOME_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    title: "SignalKiln: evidence for every issue and pull request",
    description: HOME_DESCRIPTION,
    type: "website",
  },
};

const records = snapshot.records;
const issue4 = records.find((record) => record.number === 4 && record.kind === "issue") ?? null;
const issue7 = records.find((record) => record.number === 7 && record.kind === "issue") ?? null;
const pr5 = records.find((record) => record.number === 5 && record.kind === "pull_request") ?? null;
const pr8 = records.find((record) => record.number === 8 && record.kind === "pull_request") ?? null;
const shotRecord = productShotRecord(records);

const duplicatesModelRun = evalData.duplicates.runs.find((run) => run.mode === "model");
const fixedModelRun = evalData.alreadyFixed.runs.find((run) => run.mode === "model");

function CheckGlyph({ icon }: { readonly icon: CheckIcon }) {
  const shape = (() => {
    switch (icon) {
      case "search":
        return (
          <>
            <circle cx="9" cy="9" r="5.5" />
            <path d="M13 13l4 4" strokeLinecap="round" />
          </>
        );
      case "link":
        return (
          <>
            <circle cx="5" cy="10" r="2" />
            <circle cx="15" cy="10" r="2" />
            <path d="M7 10h6" />
          </>
        );
      case "overlap":
        return (
          <>
            <rect x="3" y="3" width="10" height="10" rx="2" />
            <rect x="7" y="7" width="10" height="10" rx="2" />
          </>
        );
      case "terminal":
        return <path d="M4 5l4 4-4 4M10 15h6" strokeLinecap="round" strokeLinejoin="round" />;
      case "diff":
        return (
          <path
            d="M5 4v12M15 4v6M15 14v2M5 4a2 2 0 100 0M15 10a2 2 0 100 4"
            strokeLinecap="round"
          />
        );
      case "chat":
        return <path d="M4 5h12v8H9l-4 3v-3H4z" strokeLinejoin="round" />;
    }
  })();
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
    >
      {shape}
    </svg>
  );
}

const prIntegrityCounts = pr5 === null ? null : integrityCountsOf(pr5);
const fixedFlagged = fixedModelRun?.counts.flagged ?? 0;
const fixedCorrect = fixedModelRun?.counts.correctFlags ?? 0;
const fixedPrecision = fixedModelRun?.precision ?? null;
const duplicatesRun = duplicatesModelRun;
const integrityCostUsd =
  pr5 === null ? null : pr5.checks.reduce((total, check) => total + (check.costUsd ?? 0), 0);

const checkProofs: ReadonlyArray<string | null> = [
  issue7 === null ? null : claimCheckProof(issue7),
  issue4 === null ? null : alreadyFixedProof(issue4),
  duplicatesRun === undefined
    ? null
    : `${duplicatesRun.counts.eligible} replayed pairs · ${duplicatesRun.repos.length} repositories`,
  issue7 === null ? null : reproductionProof(issue7),
  pr5 === null || prIntegrityCounts === null
    ? null
    : `PR 5 · ${prIntegrityCounts.baseFailed} fail before, ${prIntegrityCounts.headPassed} of ${prIntegrityCounts.selected} pass after`,
  askBackProof(records),
];

const homeTabs: ReadonlyArray<HomeTab> = [
  {
    id: "issues",
    label: "Issues",
    heading: "Bug reports and questions",
    copy: "On issue 4, a report with no version, SignalKiln searched from the release before the latest, found the fix among 183 commits, and labelled the issue with the release that shipped it.",
    linkLabel: "Open issue 4 in the demo",
    record: issue4,
  },
  {
    id: "pull-requests",
    label: "Pull requests",
    heading: "Pull requests that claim a fix",
    copy: "On pull request 5, a replay of a real fix, the tests it added failed on the base and passed on the change. No model was called, so the check cost nothing.",
    linkLabel: "Open pull request 5 in the demo",
    record: pr5,
  },
  {
    id: "forks",
    label: "Forks",
    heading: "Pull requests from forks",
    copy: "Pull request 8 came from a fork and skipped an existing test. Its tests ran with no secrets and the network off, and a separate job posted the result after checking it.",
    linkLabel: "Open pull request 8 in the demo",
    record: pr8,
  },
];

export default function HomePage() {
  return (
    <>
      <Band>
        <div className={styles.hero}>
          <SiteLink className={styles.badge} href={REPOSITORY_URL}>
            Open source GitHub Action · Apache-2.0
          </SiteLink>
          <h1 className={styles.heroTitle}>
            Every issue and pull request, checked before you read it.
          </h1>
          <p className={styles.lede}>
            SignalKiln verifies the claims in each new report against your repository, reproduces
            the bug in a sandbox, and posts one Evidence Card that shows what is proven and what is
            not.
          </p>
          <div className={styles.heroActions}>
            <SiteLink className="btn btnPrimary" href="/docs#quick-start">
              Install the Action
            </SiteLink>
            <SiteLink className="btn btnSecondary" href="/demo">
              View the live demo
            </SiteLink>
          </div>
          <div className={styles.install}>
            <span className={styles.installText}>{INSTALL_USES}</span>
            <CopyButton text={INSTALL_USES} />
          </div>
        </div>
        {shotRecord === null ? null : (
          <div className={styles.shot}>
            <ProductShot record={shotRecord} />
          </div>
        )}
      </Band>

      <Band>
        <div className={styles.strip}>
          <b>Replayed against real maintainer decisions in</b>
          {(duplicatesRun?.repos ?? []).map((repo) => (
            <span key={repo}>{repo}</span>
          ))}
        </div>
      </Band>

      <Band>
        <div className={`section grid ${styles.split}`}>
          <div className="span5">
            <h2>Writing a report got cheaper. Checking one did not.</h2>
            <p className={styles.sectionLede}>
              Plausible issues and pull requests now arrive faster than volunteers can verify them.
              The expensive question is no longer whether a report looks right, but whether it is.
            </p>
          </div>
          <div className="span7">
            {QUOTES.map((quote) => (
              <blockquote key={quote.source} className={styles.quote}>
                <p>&ldquo;{quote.text}&rdquo;</p>
                <cite>{quote.source}</cite>
              </blockquote>
            ))}
          </div>
        </div>
      </Band>

      <Band>
        <div className={`section ${styles.checksSection}`}>
          <div className={styles.sectionHeading}>
            <h2>Six checks. One card.</h2>
            <p className={styles.sectionLede}>
              A model suggests what to look for. Code looks it up, runs it, and decides the status.
            </p>
          </div>
        </div>
        <div className={`section ${styles.cellsTop}`}>
          <div className={styles.cells}>
            {CHECK_FEATURES.map((feature, index) => (
              <div key={feature.title} className={`${styles.cell} span4`}>
                <CheckGlyph icon={feature.icon} />
                <h3 className={styles.cellTitle}>{feature.title}</h3>
                <p className={styles.cellCopy}>{feature.sentence}</p>
                {checkProofs[index] == null ? null : (
                  <div className={styles.proof}>{checkProofs[index]}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      </Band>

      <Band>
        <div className={`section ${styles.checksSection}`}>
          <div className={styles.sectionHeading}>
            <h2>The model proposes. Code decides.</h2>
          </div>
        </div>
        <div className={`section ${styles.cellsTop}`}>
          <div className={styles.cells}>
            {STEPS.map((step) => (
              <div key={step.number} className={`${styles.cell} span3`}>
                <div className={styles.stepNumber}>{step.number}</div>
                <h3 className={styles.cellTitle}>{step.title}</h3>
                <p className={styles.cellCopy}>{step.sentence}</p>
              </div>
            ))}
          </div>
        </div>
      </Band>

      <Band>
        <div className="section">
          <div className={styles.sectionHeading}>
            <h2>One card for every kind of item.</h2>
          </div>
          <HomeTabs tabs={homeTabs} />
        </div>
      </Band>

      <Band>
        <div className={`section grid ${styles.split}`}>
          <div className="span6">
            <h2>Built for code you did not write.</h2>
            <p className={styles.sectionLede}>
              Every report and pull request is treated as untrusted until code has checked it.
            </p>
            <ul className={styles.ticks}>
              {SECURITY_STATEMENTS.map((statement) => (
                <li key={statement}>
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      d="M3 8.5l3 3 7-7"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {statement}
                </li>
              ))}
            </ul>
            <SiteLink className={`link ${styles.inlineLink}`} href="/docs#security">
              Read the security model
            </SiteLink>
          </div>
          <div className="span6">
            <div className={styles.lane}>
              <h3 className={styles.laneTitle}>Untrusted job</h3>
              <div className={styles.laneTag}>pull_request · reproduce</div>
              <ul>
                <li>Runs tests and reproduction scripts</li>
                <li>No secrets, read-only token</li>
                <li>Network off, memory and time limits</li>
              </ul>
            </div>
            <div className={styles.handoff}>
              <span className={styles.handoffBar} aria-hidden="true" />A JSON result, at most 64 KB,
              schema checked, matched to the open pull request&apos;s head commit
            </div>
            <div className={styles.lane}>
              <h3 className={styles.laneTitle}>Trusted job</h3>
              <div className={styles.laneTag}>issues · workflow_run</div>
              <ul>
                <li>Holds the model key</li>
                <li>Never checks out pull request code</li>
                <li>Posts and edits the one card</li>
              </ul>
            </div>
          </div>
        </div>
      </Band>

      <Band>
        <div className={`section ${styles.checksSection}`}>
          <div className={styles.sectionHeading}>
            <h2>Measured on real history. Misses included.</h2>
          </div>
        </div>
        <div className={`section ${styles.cellsTop}`}>
          <div className={styles.cells}>
            <div className={`${styles.cell} ${styles.stat} span3`}>
              <div className={styles.statValue}>
                {fixedPrecision === null ? "n/a" : fixedPrecision.toFixed(3)}
              </div>
              <div className={styles.statCopy}>
                Already-fixed precision. {fixedCorrect} of {fixedFlagged} flags named the real fix
                on a psf/black sample.
              </div>
            </div>
            <div className={`${styles.cell} ${styles.stat} span3`}>
              <div className={styles.statValue}>
                {duplicatesRun === undefined || duplicatesRun.clusterPrecision === null
                  ? "n/a"
                  : duplicatesRun.clusterPrecision.toFixed(3)}
              </div>
              <div className={styles.statCopy}>
                Duplicate cluster precision over{" "}
                {duplicatesRun === undefined ? "the" : duplicatesRun.counts.eligible} pairs. Below
                our 0.8 target, published as measured.
              </div>
            </div>
            <div className={`${styles.cell} ${styles.stat} span3`}>
              <div className={styles.statValue}>
                {prIntegrityCounts === null
                  ? "n/a"
                  : `${prIntegrityCounts.headPassed} of ${prIntegrityCounts.selected}`}
              </div>
              <div className={styles.statCopy}>
                Tests passing after the real fix, with {prIntegrityCounts?.baseFailed ?? 0} of them
                failing before it.
              </div>
            </div>
            <div className={`${styles.cell} ${styles.stat} span3`}>
              <div className={styles.statValue}>
                {integrityCostUsd === null ? "n/a" : `$${integrityCostUsd.toFixed(0)}`}
              </div>
              <div className={styles.statCopy}>
                Model cost of a pull request integrity check. It is code only.
              </div>
            </div>
          </div>
        </div>
      </Band>

      <Band>
        <div className="section">
          <div className={styles.sectionHeading}>
            <h2>Frequently asked</h2>
          </div>
          <div className={styles.faq}>
            {FAQ.map((entry) => (
              <details key={entry.question}>
                <summary>{entry.question}</summary>
                <p>{entry.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </Band>

      <Band>
        <div className={styles.cta}>
          <h2>Start with one workflow file.</h2>
          <p className={styles.ctaLede}>
            One secret. Read-only by default. Nothing is closed or merged for you.
          </p>
          <div className={styles.heroActions}>
            <SiteLink className="btn btnPrimary" href="/docs#quick-start">
              Install the Action
            </SiteLink>
            <SiteLink className="btn btnSecondary" href={REPOSITORY_URL}>
              View on GitHub
            </SiteLink>
          </div>
        </div>
      </Band>
    </>
  );
}

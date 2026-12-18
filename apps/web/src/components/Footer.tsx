import { DEMO_REPOSITORY_URL, REPOSITORY_URL } from "@/lib/content";
import styles from "./Footer.module.css";
import SiteLink from "./Link";
import Mark from "./Mark";

/** The footer: the last section of the frame, with the 20px lockup. */
export default function Footer() {
  return (
    <footer className={styles.footer}>
      <span className="cross crossLeft" aria-hidden="true" />
      <span className="cross crossRight" aria-hidden="true" />
      <div className={styles.columns}>
        <div>
          <SiteLink className={styles.brand} href="/">
            <Mark height={20} />
            SignalKiln
          </SiteLink>
          <p className={styles.about}>
            Evidence for every issue and pull request, before a maintainer spends time on it.
          </p>
        </div>
        <div>
          <h2 className={styles.heading}>Product</h2>
          <SiteLink href="/">Overview</SiteLink>
          <SiteLink href="/demo">Live demo</SiteLink>
          <SiteLink href="/results">Results</SiteLink>
        </div>
        <div>
          <h2 className={styles.heading}>Docs</h2>
          <SiteLink href="/docs#quick-start">Install</SiteLink>
          <SiteLink href="/docs#workflows">Workflows</SiteLink>
          <SiteLink href="/docs#modes">Modes</SiteLink>
          <SiteLink href="/docs#security">Security model</SiteLink>
          <SiteLink href="/docs#troubleshooting">Troubleshooting</SiteLink>
        </div>
        <div>
          <h2 className={styles.heading}>Project</h2>
          <SiteLink href={REPOSITORY_URL}>Source code</SiteLink>
          <SiteLink href={DEMO_REPOSITORY_URL}>Demo repository</SiteLink>
          <SiteLink href={`${REPOSITORY_URL}/blob/main/LICENSE`}>Apache-2.0 license</SiteLink>
        </div>
      </div>
      <div className={styles.bar}>
        <span>SignalKiln never closes, approves, or merges anything.</span>
        <span>Runs on open-weight models.</span>
      </div>
    </footer>
  );
}

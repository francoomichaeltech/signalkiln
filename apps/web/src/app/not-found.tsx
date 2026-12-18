import type { Metadata } from "next";
import Band from "@/components/Band";
import SiteLink from "@/components/Link";
import styles from "./NotFound.module.css";

export const metadata: Metadata = {
  title: "Page not found",
  description: "This page could not be found.",
};

export default function NotFound() {
  return (
    <Band>
      <div className={`section ${styles.wrap}`}>
        <div className="mono sub">404</div>
        <h1 className={styles.title}>This page could not be found.</h1>
        <p className={styles.lede}>The link may be old or mistyped.</p>
        <div className={styles.actions}>
          <SiteLink className="btn btnPrimary" href="/">
            Go to the home page
          </SiteLink>
          <SiteLink className="btn btnSecondary" href="/docs">
            Read the docs
          </SiteLink>
        </div>
      </div>
    </Band>
  );
}

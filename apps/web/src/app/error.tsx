"use client";

import { useEffect } from "react";
import Band from "@/components/Band";
import SiteLink from "@/components/Link";
import styles from "./NotFound.module.css";

/**
 * The route error boundary: a plain explanation, a Retry that re-renders the
 * route, and a link back to the home page.
 */
export default function ErrorBoundary({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <Band>
      <div className={`section ${styles.wrap}`}>
        <div className="mono sub">Error</div>
        <h1 className={styles.title}>Something went wrong on this page.</h1>
        <p className={styles.lede}>
          The page could not be rendered. Try again, or go back to the home page.
        </p>
        <div className={styles.actions}>
          <button type="button" className="btn btnPrimary" onClick={reset}>
            Retry
          </button>
          <SiteLink className="btn btnSecondary" href="/">
            Back to home
          </SiteLink>
        </div>
      </div>
    </Band>
  );
}

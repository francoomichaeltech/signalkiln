import type { Metadata } from "next";
import Band from "@/components/Band";
import DemoBrowser from "@/components/DemoBrowser";
import SiteLink from "@/components/Link";
import { DEMO_REPOSITORY_URL } from "@/lib/content";
import { snapshot } from "@/lib/data";
import styles from "./Demo.module.css";

export const metadata: Metadata = {
  title: "Live demo",
  description:
    "Evidence Cards that SignalKiln posted on signalkiln-demo, a public mirror of psf/black, read from the card records in the snapshot.",
  alternates: { canonical: "/demo" },
  openGraph: {
    title: "SignalKiln live demo",
    description:
      "Evidence Cards that SignalKiln posted on signalkiln-demo, a public mirror of psf/black, read from the card records in the snapshot.",
    type: "website",
  },
};

export default function DemoPage() {
  return (
    <>
      <Band>
        <div className={`section ${styles.head}`}>
          <h1 className={styles.title}>Live demo</h1>
          <p className={styles.lede}>
            Evidence Cards that SignalKiln posted on signalkiln-demo, a public mirror of psf/black.
            Issues are replays of real upstream reports. Constructed demos are marked as such.
          </p>
          <div className={styles.meta}>
            Data from {snapshot.repository}, snapshot {snapshot.generatedAt} ·{" "}
            <SiteLink className="link" href={DEMO_REPOSITORY_URL}>
              Open the repository
            </SiteLink>
          </div>
        </div>
      </Band>
      <Band>
        <DemoBrowser records={snapshot.records} repository={snapshot.repository} />
      </Band>
      <Band>
        <div className={`section ${styles.footNote}`}>
          <p className="sub">
            SignalKiln reports evidence only. It never closes, approves, or merges anything.
          </p>
        </div>
      </Band>
    </>
  );
}

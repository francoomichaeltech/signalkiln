import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Band from "@/components/Band";
import SiteLink from "@/components/Link";
import RecordCard from "@/components/RecordCard";
import { snapshot } from "@/lib/data";
import { recordTitle } from "@/lib/records";
import styles from "../Demo.module.css";

export function generateStaticParams(): Array<{ readonly number: string }> {
  return snapshot.records.map((record) => ({ number: String(record.number) }));
}

export const dynamicParams = false;

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly number: string }>;
}): Promise<Metadata> {
  const { number } = await params;
  const record = snapshot.records.find((candidate) => String(candidate.number) === number);
  if (record === undefined) {
    return { title: "Card not found" };
  }
  const title = recordTitle(record);
  return {
    title: `${title} · ${record.kind === "issue" ? "Issue" : "Pull request"} #${record.number}`,
    description: record.summary,
    alternates: { canonical: `/demo/${record.number}` },
    openGraph: {
      title: `${title} · SignalKiln demo`,
      description: record.summary,
      type: "website",
    },
  };
}

export default async function DemoItemPage({
  params,
}: {
  readonly params: Promise<{ readonly number: string }>;
}) {
  const { number } = await params;
  const record = snapshot.records.find((candidate) => String(candidate.number) === number);
  if (record === undefined) {
    notFound();
  }
  return (
    <Band>
      <div className={styles.detail}>
        <SiteLink className={`link ${styles.back}`} href="/demo">
          Back to the demo
        </SiteLink>
        <RecordCard record={record} titleId="record-title" />
      </div>
    </Band>
  );
}

"use client";

import type { EvidenceCardRecord } from "@signalkiln/core/cardRecord";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  demoKpis,
  filterRecords,
  forkSourceOf,
  type ItemKind,
  isConstructedDemo,
  recordSpend,
  recordTitle,
} from "@/lib/records";
import styles from "./DemoBrowser.module.css";
import SiteLink from "./Link";
import RecordCard from "./RecordCard";

const KIND_OPTIONS: ReadonlyArray<{ readonly value: ItemKind; readonly label: string }> = [
  { value: "all", label: "All" },
  { value: "issue", label: "Issues" },
  { value: "pull_request", label: "Pull requests" },
];

function money(costUsd: number): string {
  return `$${costUsd.toFixed(4)}`;
}

/**
 * The live demo: KPI row, kind and text filters, the ordered queue table, and
 * a right-side drawer that shows the full card and updates the URL to
 * /demo/[number]. Escape closes the drawer and returns focus to the row.
 */
export default function DemoBrowser({
  records,
  repository,
}: {
  readonly records: ReadonlyArray<EvidenceCardRecord>;
  readonly repository: string;
}) {
  const [kind, setKind] = useState<ItemKind>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const kpis = demoKpis(records);
  const rows = filterRecords(records, kind, query);
  const selectedRecord =
    selected === null ? null : (records.find((record) => record.number === selected) ?? null);

  // "/" focuses the text filter, unless the user is already typing somewhere.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/") {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const closeDrawer = useCallback(() => {
    if (
      typeof window !== "undefined" &&
      window.history.state !== null &&
      (window.history.state as { drawer?: unknown }).drawer !== undefined
    ) {
      window.history.back();
      return;
    }
    setSelected(null);
  }, []);

  // Escape closes the open drawer.
  useEffect(() => {
    if (selected === null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected, closeDrawer]);

  // Keep the drawer in step with browser history, and move focus in and out.
  useEffect(() => {
    const onPopState = () => {
      const state = window.history.state as { drawer?: unknown } | null;
      const number = typeof state?.drawer === "number" ? state.drawer : null;
      setSelected(
        number !== null && records.some((record) => record.number === number) ? number : null,
      );
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [records]);

  useEffect(() => {
    if (selected !== null) {
      closeRef.current?.focus();
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = "";
      };
    }
    return undefined;
  }, [selected]);

  // After the drawer closes, return focus to the row that opened it.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && selected === null) {
      returnFocusRef.current?.focus();
    }
    wasOpen.current = selected !== null;
  }, [selected]);

  const openDrawer = (number: number, trigger: HTMLElement | null) => {
    returnFocusRef.current = trigger;
    window.history.pushState({ drawer: number }, "", `/demo/${number}`);
    setSelected(number);
  };

  return (
    <div>
      <div className={styles.kpis}>
        <div className={styles.kpi}>
          <div className={styles.kpiValue}>{kpis.items}</div>
          <div className={styles.kpiLabel}>Items with a card</div>
        </div>
        <div className={styles.kpi}>
          <div className={styles.kpiValue}>{kpis.verifiedChecks}</div>
          <div className={styles.kpiLabel}>Verified checks</div>
        </div>
        <div className={styles.kpi}>
          <div className={styles.kpiValue}>{kpis.failedChecks}</div>
          <div className={styles.kpiLabel}>Failed checks</div>
        </div>
        <div className={styles.kpi}>
          <div className={styles.kpiValue}>{kpis.unverifiedChecks}</div>
          <div className={styles.kpiLabel}>Unverified checks</div>
        </div>
        <div className={styles.kpi}>
          <div className={styles.kpiValue}>{money(kpis.modelSpend)}</div>
          <div className={styles.kpiLabel}>Model spend shown</div>
        </div>
      </div>

      <div className={styles.toolbar}>
        <fieldset className={styles.seg} aria-label="Item type">
          {KIND_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={styles.segButton}
              aria-pressed={kind === option.value}
              onClick={() => setKind(option.value)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
        <input
          ref={searchRef}
          className={styles.search}
          type="search"
          placeholder="Filter by title, label, or number"
          aria-label="Filter items"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {rows.length === 0 ? (
        <p className={styles.empty}>No items match these filters.</p>
      ) : (
        <div className="tableWrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Checks</th>
                <th scope="col">Labels</th>
                <th scope="col" className="num">
                  Model spend
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((record) => {
                const fork = forkSourceOf(record);
                const kindLabel = record.kind === "issue" ? "Issue" : "Pull request";
                return (
                  <tr key={record.number} className={styles.row}>
                    <td>
                      <SiteLink
                        href={`/demo/${record.number}`}
                        className={styles.rowLink}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                            return;
                          }
                          event.preventDefault();
                          openDrawer(record.number, event.currentTarget);
                        }}
                      >
                        {recordTitle(record)}
                      </SiteLink>
                      <div className="sub">
                        {kindLabel} #{record.number}
                        {isConstructedDemo(record) ? " · constructed demo" : ""}
                        {fork === null ? "" : ` · from fork ${fork}`}
                      </div>
                    </td>
                    <td>
                      <span className={styles.dots} aria-hidden="true">
                        {record.checks.map((check) => (
                          <span key={check.id} className={styles.dot} data-status={check.status} />
                        ))}
                      </span>
                      {record.checks.filter((check) => check.status === "verified").length} verified
                      · {record.checks.filter((check) => check.status === "failed").length} failed ·{" "}
                      {record.checks.filter((check) => check.status === "unverified").length}{" "}
                      unverified
                    </td>
                    <td>
                      {record.labels.length === 0 ? (
                        <span className="sub">None</span>
                      ) : (
                        record.labels.map((label) => (
                          <span key={label} className="chip">
                            {label}
                          </span>
                        ))
                      )}
                    </td>
                    <td className="num">{money(recordSpend(record))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className={`sub ${styles.note}`}>
        Items with a Failed check or a verified fix come first, then verified reproductions, then
        the rest. Select a row to open its card.
      </p>

      {selectedRecord === null ? null : (
        <>
          <button
            type="button"
            className={styles.scrim}
            aria-label="Close card"
            onClick={closeDrawer}
          />
          <aside
            className={styles.drawer}
            role="dialog"
            aria-modal="true"
            aria-labelledby="record-title"
          >
            <div className={styles.drawerTop}>
              <span className="sub">Data from {repository}</span>
              <button
                ref={closeRef}
                type="button"
                className="btn btnSmall btnSecondary"
                onClick={closeDrawer}
              >
                Close
              </button>
            </div>
            <RecordCard record={selectedRecord} titleId="record-title" />
          </aside>
        </>
      )}
    </div>
  );
}

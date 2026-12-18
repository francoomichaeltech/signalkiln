"use client";

import type { EvidenceCardRecord } from "@signalkiln/core/cardRecord";
import { useRef, useState } from "react";
import { checkTitle } from "@/lib/records";
import { nextTabIndex } from "@/lib/tabs";
import styles from "./HomeTabs.module.css";
import SiteLink from "./Link";
import Status from "./Status";

export interface HomeTab {
  readonly id: string;
  readonly label: string;
  readonly heading: string;
  readonly copy: string;
  readonly linkLabel: string;
  readonly record: EvidenceCardRecord | null;
}

/**
 * The three tabs on the home page (Issues, Pull requests, Forks). Each panel
 * shows the real record and links to /demo/[number]. Arrow keys move between
 * tabs, Home and End jump to the ends, and the selected tab is focusable.
 */
export default function HomeTabs({ tabs }: { readonly tabs: ReadonlyArray<HomeTab> }) {
  const [selected, setSelected] = useState(0);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (index: number) => {
    const bounded = ((index % tabs.length) + tabs.length) % tabs.length;
    setSelected(bounded);
    tabRefs.current[bounded]?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const target = nextTabIndex(selected, event.key, tabs.length);
    if (target !== selected) {
      event.preventDefault();
      select(target);
    }
  };

  return (
    <div>
      <div className={styles.tablist} role="tablist" aria-label="Item types">
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-controls={`panel-${tab.id}`}
            aria-selected={selected === index}
            tabIndex={selected === index ? 0 : -1}
            className={styles.tab}
            onClick={() => select(index)}
            onKeyDown={onKeyDown}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, index) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`panel-${tab.id}`}
          aria-labelledby={`tab-${tab.id}`}
          hidden={selected !== index}
          className={styles.panel}
        >
          <div>
            <h3 className={styles.panelTitle}>{tab.heading}</h3>
            <p className={styles.panelCopy}>{tab.copy}</p>
            {tab.record === null ? null : (
              <SiteLink className={`link ${styles.panelLink}`} href={`/demo/${tab.record.number}`}>
                {tab.linkLabel}
              </SiteLink>
            )}
          </div>
          {tab.record === null ? null : (
            <div className={styles.mini}>
              {tab.record.checks.map((check) => (
                <div key={check.id} className={styles.miniRow}>
                  <b>{checkTitle(check.id)}</b>
                  <Status status={check.status} />
                  <span className={styles.miniEvidence}>
                    {check.evidence.map((entry) => entry.text).join(" ")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

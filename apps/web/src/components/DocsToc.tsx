"use client";

import { useEffect, useState } from "react";
import styles from "./DocsToc.module.css";
import SiteLink from "./Link";

export interface TocEntry {
  readonly id: string;
  readonly title: string;
}

export interface TocGroup {
  readonly heading: string;
  readonly entries: ReadonlyArray<TocEntry>;
}

/**
 * The docs table of contents: a list of anchor links whose active entry
 * follows the section in view, tracked with an IntersectionObserver.
 */
export default function DocsToc({ groups }: { readonly groups: ReadonlyArray<TocGroup> }) {
  const [active, setActive] = useState<string | null>(groups[0]?.entries[0]?.id ?? null);

  useEffect(() => {
    const ids = groups.flatMap((group) => group.entries.map((entry) => entry.id));
    const sections = ids
      .map((id) => document.getElementById(id))
      .filter((element): element is HTMLElement => element !== null);
    if (sections.length === 0) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top);
        const first = visible[0];
        if (first !== undefined) {
          setActive(first.target.id);
        }
      },
      { rootMargin: "-80px 0px -60% 0px", threshold: 0 },
    );
    for (const section of sections) {
      observer.observe(section);
    }
    return () => observer.disconnect();
  }, [groups]);

  return (
    <nav className={styles.toc} aria-label="On this page">
      {groups.map((group) => (
        <div key={group.heading}>
          <div className={styles.groupHeading}>{group.heading}</div>
          {group.entries.map((entry) => (
            <SiteLink
              key={entry.id}
              href={`#${entry.id}`}
              className={styles.link}
              ariaCurrent={active === entry.id ? "location" : undefined}
            >
              {entry.title}
            </SiteLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

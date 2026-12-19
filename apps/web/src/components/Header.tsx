"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { REPOSITORY_URL } from "@/lib/content";
import styles from "./Header.module.css";
import SiteLink from "./Link";
import Mark from "./Mark";
import ThemeControl, { MobileThemeControl } from "./ThemeControl";

const NAV_LINKS: ReadonlyArray<{ readonly href: string; readonly label: string }> = [
  { href: "/", label: "Product" },
  { href: "/demo", label: "Demo" },
  { href: "/results", label: "Results" },
  { href: "/docs", label: "Docs" },
];

function isCurrent(pathname: string, href: string): boolean {
  if (href === "/") {
    return pathname === "/";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The sticky header inside the frame: 72px tall, its bottom border appears
 * only after scrolling. The lockup is the mark and the wordmark; the first
 * navigation link sits 28px after it.
 */
export default function Header() {
  const pathname = usePathname();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 0);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    // Close the mobile menu whenever the route changes.
    if (pathname !== "") {
      setMenuOpen(false);
    }
  }, [pathname]);

  return (
    <header className={styles.header} data-scrolled={scrolled ? "true" : "false"}>
      <div className={styles.inner}>
        <SiteLink className={styles.brand} href="/">
          <Mark height={22} />
          SignalKiln
        </SiteLink>
        <nav className={styles.links} aria-label="Main">
          {NAV_LINKS.map((link) => (
            <SiteLink
              key={link.href}
              href={link.href}
              className={styles.navLink}
              ariaCurrent={isCurrent(pathname, link.href) ? "page" : undefined}
            >
              {link.label}
            </SiteLink>
          ))}
        </nav>
        <div className={styles.right}>
          <ThemeControl />
          <SiteLink className="btn btnSmall btnSecondary" href={REPOSITORY_URL}>
            GitHub
          </SiteLink>
          <SiteLink className="btn btnSmall btnPrimary" href="/docs#quick-start">
            Install
          </SiteLink>
        </div>
        <MobileThemeControl className={styles.themeButton} />
        <button
          type="button"
          className={styles.burger}
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
            <path
              d={menuOpen ? "M5 5l10 10M15 5L5 15" : "M3 6h14M3 14h14"}
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
      {menuOpen ? (
        <nav id="mobile-menu" className={styles.mobileMenu} aria-label="Mobile">
          {NAV_LINKS.map((link) => (
            <SiteLink
              key={link.href}
              href={link.href}
              ariaCurrent={isCurrent(pathname, link.href) ? "page" : undefined}
            >
              {link.label}
            </SiteLink>
          ))}
          <SiteLink href={REPOSITORY_URL}>GitHub</SiteLink>
        </nav>
      ) : null}
    </header>
  );
}

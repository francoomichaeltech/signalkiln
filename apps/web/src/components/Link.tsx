import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";

// One link component for the whole site: internal hrefs (site routes and
// anchors) open in the same tab through next/link; external hrefs open in a
// new tab with a trailing arrow and a visually hidden note. No page decides
// this by hand.

const ABSOLUTE_HREF_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

/** True when the href is an absolute URL to another site. Pure. */
export function isExternalHref(href: string): boolean {
  return ABSOLUTE_HREF_PATTERN.test(href);
}

function ExternalArrow() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    >
      <path d="M2.5 9.5L9.5 2.5M4 2.5h5.5V8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface LinkProps {
  readonly href: string;
  readonly children?: ReactNode;
  readonly className?: string | undefined;
  readonly ariaCurrent?: "page" | "location" | undefined;
  readonly onClick?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
}

export default function SiteLink({ href, children, className, ariaCurrent, onClick }: LinkProps) {
  if (isExternalHref(href)) {
    return (
      <a
        href={href}
        className={className}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
      >
        {children}
        <ExternalArrow />
        <span className="visuallyHidden">(opens in a new tab)</span>
      </a>
    );
  }
  const classNameProps = className === undefined ? {} : { className };
  const currentProps = ariaCurrent === undefined ? {} : { "aria-current": ariaCurrent };
  const clickProps = onClick === undefined ? {} : { onClick };
  return (
    <Link href={href} {...classNameProps} {...clickProps} {...currentProps}>
      {children}
    </Link>
  );
}

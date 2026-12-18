import type { ReactNode } from "react";

/**
 * One section of the frame, with the decorative cross marks where the
 * section rule meets the vertical guide lines. The frame itself is a single
 * continuous column in the root layout.
 */
export default function Band({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <section className={className === undefined ? "band" : `band ${className}`}>
      <span className="cross crossLeft" aria-hidden="true" />
      <span className="cross crossRight" aria-hidden="true" />
      {children}
    </section>
  );
}

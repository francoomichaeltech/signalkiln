/**
 * The SignalKiln mark: three vertical bars, 4 units wide and 2 units apart,
 * with heights 9, 18 and 13 units, skewed exactly -12 degrees. The viewBox
 * is the tight bounding box (19 by 18 units), so the mark scales cleanly to
 * any height. Solid fill in the current text colour. Decorative.
 */
export default function Mark({ height = 22 }: { readonly height?: number }) {
  const width = Math.round(((height * 19) / 18) * 100) / 100;
  return (
    <svg viewBox="0 0 19 18" width={width} height={height} aria-hidden="true" focusable="false">
      <g fill="currentColor">
        {/* Bars on a baseline at y=18; a -12 degree skew shifts each top edge
            right by height times tan(12 degrees). */}
        <polygon points="0,18 4,18 5.91,9 1.91,9" />
        <polygon points="6,18 10,18 13.83,0 9.83,0" />
        <polygon points="12,18 16,18 18.76,5 14.76,5" />
      </g>
    </svg>
  );
}

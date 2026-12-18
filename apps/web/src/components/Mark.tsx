/**
 * The SignalKiln mark: three vertical bars, 4 units wide and 2 units apart,
 * with heights 9, 18 and 13 units, skewed exactly -12 degrees. Solid fill in
 * the current text colour. Decorative.
 */
export default function Mark({ height = 18 }: { readonly height?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={height} height={height} aria-hidden="true" focusable="false">
      <g fill="currentColor">
        {/* Bars on a baseline at y=25; a -12 degree skew shifts each top edge
            right by height times tan(12 degrees). */}
        <polygon points="8,25 12,25 13.9,16 9.9,16" />
        <polygon points="14,25 18,25 21.8,7 17.8,7" />
        <polygon points="20,25 24,25 26.8,12 22.8,12" />
      </g>
    </svg>
  );
}

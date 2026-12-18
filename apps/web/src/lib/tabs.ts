// Keyboard movement for tab lists, per the WAI-ARIA tabs pattern: ArrowLeft
// and ArrowRight move with wraparound, Home and End jump to the ends. Pure.

/** The tab index that should take focus after the given key press. Pure. */
export function nextTabIndex(current: number, key: string, count: number): number {
  if (count <= 0) {
    return current;
  }
  const bounded = ((current % count) + count) % count;
  if (key === "ArrowRight") {
    return (bounded + 1) % count;
  }
  if (key === "ArrowLeft") {
    return (bounded - 1 + count) % count;
  }
  if (key === "Home") {
    return 0;
  }
  if (key === "End") {
    return count - 1;
  }
  return bounded;
}

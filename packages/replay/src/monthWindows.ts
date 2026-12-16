import { calendarDate, formatDate } from "./dates.ts";

export interface DateWindow {
  readonly since: string;
  readonly until: string;
}

/**
 * Splits a closed-date window into one window per calendar month, so each
 * GitHub search stays under the 1000-result search cap. The windows are
 * contiguous and do not overlap: day-granular dates make month boundaries safe.
 */
export function splitWindowByMonth(since: string, until: string): DateWindow[] {
  const sinceDate = calendarDate(since);
  const untilDate = calendarDate(until);
  if (sinceDate.getTime() > untilDate.getTime()) {
    throw new Error(
      `The window start (${since}) is after the window end (${until}). Swap --since and --until and try again.`,
    );
  }
  const windows: DateWindow[] = [];
  let cursor = sinceDate;
  while (cursor.getTime() <= untilDate.getTime()) {
    const monthStart = Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1);
    // Day 0 of the next month is the last day of the current month.
    const monthEnd = Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0);
    const windowStart = Math.max(monthStart, cursor.getTime());
    const windowEnd = Math.min(monthEnd, untilDate.getTime());
    windows.push({
      since: formatDate(new Date(windowStart)),
      until: formatDate(new Date(windowEnd)),
    });
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  return windows;
}

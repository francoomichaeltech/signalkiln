const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Checks that a string is a real calendar date in YYYY-MM-DD form. Rejects
 * impossible dates such as 2024-02-31 even though the pattern matches.
 */
export function isCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE_PATTERN.test(value)) {
    return false;
  }
  const parts = value.split("-");
  const year = Number.parseInt(parts[0] ?? "", 10);
  const month = Number.parseInt(parts[1] ?? "", 10);
  const day = Number.parseInt(parts[2] ?? "", 10);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * Parses a YYYY-MM-DD string into a UTC Date. Throws a descriptive error when
 * the value is not a calendar date.
 */
export function calendarDate(value: string): Date {
  if (!isCalendarDate(value)) {
    throw new Error(`"${value}" is not a calendar date in YYYY-MM-DD form.`);
  }
  const parts = value.split("-");
  const year = Number.parseInt(parts[0] ?? "", 10);
  const month = Number.parseInt(parts[1] ?? "", 10);
  const day = Number.parseInt(parts[2] ?? "", 10);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Formats a Date as YYYY-MM-DD in UTC.
 */
export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

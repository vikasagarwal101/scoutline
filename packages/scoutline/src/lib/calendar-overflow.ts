/**
 * Calendar-overflow check shared by every cutoff that accepts an ISO date
 * (`archive --since`, `history recall --as-of`, `history export --since`).
 *
 * `Date.parse` rolls an impossible day into the next month (`2026-02-30`
 * is March 2, `2026-02-29` is March 1 outside a leap year) instead of
 * failing, so a NaN check alone lets the boundary move. Every field must
 * be in range (`2023-13-45` rolls over in the constructor rather than
 * throwing). The calendar fields of the INPUT digits are checked against
 * the calendar itself — no Date projection: both host-local getters and
 * the UTC projection are wrong for some input class (local: UTC-negative
 * zones reject valid plain dates; UTC: a valid `2023-01-01T00:00:00+05:00`
 * projects to UTC 2022-12-31). A pure field check is timezone-independent
 * and offset-correct by construction.
 *
 * Values that do not open with a numeric year-month-day (epoch-ms, other
 * legacy spellings) are not this check's business: `false`.
 */
export function isCalendarOverflow(value: string): boolean {
  // Year-first numeric dates as both V8's ISO parser and its legacy
  // fallback read them: a 4-6 digit year, a padded or unpadded month
  // and day.
  const m = /^(\d{4,6})-(\d{1,2})-(\d{1,2})/.exec(value.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return true;
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day < 1 || day > (daysInMonth[month - 1] ?? 30);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

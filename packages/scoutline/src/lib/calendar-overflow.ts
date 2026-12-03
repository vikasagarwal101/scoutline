// The ISO 8601 date, date-time and expanded-year spellings, with t and z
// in either case. V8 reads these as written and sends anything else to its
// fallback parser, including a value with surrounding whitespace.
const ISO_DATE_TIME =
  /^(\d{4}|[+-]\d{6})-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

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
  // fallback read them: a 4-6 digit year with an optional sign (the ISO
  // expanded form, `+002026-02-30`), then the WHOLE month and day digit
  // components, so `2026-02-029` is day 29 and `2026-2-001` is day 1.
  const m = /^([+-]?\d{4,6})-(\d+)-(\d+)/.exec(value.trim());
  if (!m) return false;
  const year = Math.abs(Number(m[1]));
  // Outside the ISO spelling, V8's fallback parser can read a leading
  // number below 32 as a month or a day and reorder the date (`0012-2-30`
  // is 2 Dec 2030). Such a year is judged only when written in ISO form.
  if (year < 32 && !ISO_DATE_TIME.test(value)) return false;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return true;
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day < 1 || day > (daysInMonth[month - 1] ?? 30);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

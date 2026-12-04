/**
 * Unit rows for the shared calendar validator behind `archive --since`,
 * `history recall --as-of` and `history export --since`. The history
 * cutoffs are driven through the compiled CLI in
 * history-cutoff-calendar.test.js; these rows cover what argv cannot carry.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isCalendarOverflow } from "../dist/lib/calendar-overflow.js";

describe("isCalendarOverflow", () => {
  it("a negative expanded year is read like a positive one, though argv cannot carry it", () => {
    // `--as-of -002026-02-30` never reaches the date parser: in the space
    // form and the equals form alike the argument parser reads the value
    // as a flag-like token and answers with its own VALIDATION_ERROR.
    assert.equal(isCalendarOverflow("-002026-02-30"), true);
    assert.equal(isCalendarOverflow("-002026-2-30"), true);
    assert.equal(isCalendarOverflow("-002024-02-29"), false);
  });

  it("outside the ISO spelling a year below 32 is left to Date.parse, which may read it as a month or day", () => {
    // Date.parse("0012-2-30") is 2 Dec 2030, not a rolled 30 Feb.
    assert.equal(isCalendarOverflow("0012-2-30"), false);
    // The ISO spelling is judged as written at any year.
    assert.equal(isCalendarOverflow("0012-02-30"), true);
    // From 32 up a leading number can be neither a month nor a day.
    assert.equal(isCalendarOverflow("0032-2-30"), true);
    // Lower-case t and z are read by the ISO parser as well.
    assert.equal(isCalendarOverflow("0012-02-30t00:00:00z"), true);
    assert.equal(isCalendarOverflow("0012-02-29t00:00:00z"), false);
  });

  it("surrounding whitespace is not the ISO spelling: the fallback parser reads such a value another way", () => {
    // Date.parse(" 0012-02-30") is 2 Dec 2030, not a rolled 30 Feb.
    assert.equal(isCalendarOverflow(" 0012-02-30 "), false);
    assert.equal(isCalendarOverflow("0012-02-30"), true);
  });
});

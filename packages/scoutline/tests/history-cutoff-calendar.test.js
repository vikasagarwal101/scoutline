/**
 * #463 — a cutoff that names a calendar day which does not exist is a
 * VALIDATION_ERROR for `history recall --as-of` and `history export
 * --since`. `Date.parse` rolls `2026-02-30` into March 2 instead of
 * failing, which silently moved both boundaries.
 *
 * Compiled-CLI matrix over one synthetic journal (UTC-midnight entries
 * around the February/March 2026 boundary and the 2024 leap day), seeded
 * through the real append seam and read by `bin/scoutline.js` child
 * processes — no credentials, no network.
 *
 *   - accepted spellings keep their instant and the INCLUSIVE boundary
 *     (recall `<=`, export `>=`): date, timestamp, an offset timestamp
 *     whose UTC projection is another day, epoch-ms, leap day, century
 *     leap day, and the unpadded spelling;
 *   - impossible days are rejected: Feb 30, Feb 29 outside a leap year,
 *     Apr 31, the century non-leap 1900-02-29, and the timestamp and
 *     unpadded spellings of Feb 30;
 *   - a digit component is read whole: `2026-2-001` is Feb 1 (kept) and
 *     `2026-02-029` is Feb 29 (rejected outside a leap year);
 *   - a signed expanded year is a date too: `+002026-03-02` is kept,
 *     `+002026-02-30` is rejected;
 *   - lower-case `t` and `z` are the ISO spelling too, so a small year
 *     written that way is still judged (`0012-02-30t00:00:00z`);
 *   - outside the ISO spelling a year below 32 is left to `Date.parse`:
 *     V8's fallback parser reads `0012-2-30` as 2 Dec 2030, so rejecting
 *     it would be wrong.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEntry } from "../dist/lib/journal.js";
import { runProcess } from "./helpers/run-process.js";

// `2026-03-02` sits exactly on the valid control's boundary and
// `2024-02-29` exactly on the leap day's.
const JOURNAL = [
  ["2024-02-29", Date.UTC(2024, 1, 29)],
  ["2024-03-01", Date.UTC(2024, 2, 1)],
  ["2026-02-27", Date.UTC(2026, 1, 27)],
  ["2026-03-01", Date.UTC(2026, 2, 1)],
  ["2026-03-02", Date.UTC(2026, 2, 2)],
  ["2026-03-03", Date.UTC(2026, 2, 3)],
];

const MAR_2 = Date.UTC(2026, 2, 2);
// Local midnight in the host zone. V8's fallback parser reads an unpadded
// or zero-padded-wide component as host-local time while the ISO spelling
// is UTC midnight. That timezone policy is left alone here; the child
// process inherits this process's zone.
const localMidnight = (year, month, day) => new Date(year, month - 1, day).getTime();
// `[value, expected cutoff instant]`.
const ACCEPTED = [
  ["2026-02-28", Date.UTC(2026, 1, 28)],
  ["2026-03-02", MAR_2],
  ["2026-03-02T00:00:00Z", MAR_2],
  ["2026-03-01T23:00:00-08:00", MAR_2 + 7 * 3_600_000],
  [String(MAR_2), MAR_2],
  ["2024-02-29", Date.UTC(2024, 1, 29)],
  ["2000-02-29", Date.UTC(2000, 1, 29)],
  ["2026-2-28", localMidnight(2026, 2, 28)],
  ["2026-2-001", localMidnight(2026, 2, 1)],
  ["2026-002-28", localMidnight(2026, 2, 28)],
  ["2024-02-029", localMidnight(2024, 2, 29)],
  ["+002026-03-02", MAR_2],
  ["+002024-02-29", Date.UTC(2024, 1, 29)],
  ["2026-03-02t00:00:00z", MAR_2],
  ["0012-2-30", localMidnight(2030, 12, 2)],
  ["8640000000000000", 8_640_000_000_000_000],
];
const REJECTED = [
  "2026-02-30",
  "2026-02-29",
  "2026-04-31",
  "1900-02-29",
  "2026-02-30T00:00:00Z",
  "2026-2-30",
  "2026-02-029",
  "2026-002-30",
  "+002026-02-30",
  "0012-02-30t00:00:00z",
  "8640000000000001",
  "99999999999999999",
];

const COMMANDS = [
  {
    flag: "--as-of",
    argv: (value) => ["history", "recall", "alpha", "--as-of", value],
    ids: (envelope) => envelope.results.map((result) => result.requestId),
    keeps: (timestamp, cutoff) => timestamp <= cutoff,
  },
  {
    flag: "--since",
    argv: (value) => ["history", "export", "--since", value],
    ids: (envelope) => envelope.sectionsOrder,
    keeps: (timestamp, cutoff) => timestamp >= cutoff,
  },
];

let artifactsDir;

before(async () => {
  artifactsDir = mkdtempSync(join(tmpdir(), "scoutline-history-cutoff-"));
  for (const [requestId, timestamp] of JOURNAL) {
    await appendJournalEntry(artifactsDir, {
      kind: "journal",
      requestId,
      timestamp,
      capability: "search",
      provider: { mode: "single", effective: "zai", servedFrom: "live" },
      query: "alpha",
      contentHash: "a".repeat(64),
      cacheKey: `key-${requestId}`,
      skeleton: { results: [] },
    });
  }
});

after(() => rmSync(artifactsDir, { recursive: true, force: true }));

for (const { flag, argv, ids, keeps } of COMMANDS) {
  const cutoff = (value) => runProcess(argv(value), { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } });

  describe(`${flag} keeps every real calendar day at its instant (inclusive boundary)`, () => {
    for (const [value, expected] of ACCEPTED) {
      it(`${flag} ${value}`, async () => {
        const result = await cutoff(value);
        assert.equal(result.code, 0, result.stderr);
        const envelope = JSON.parse(result.stdout);
        assert.deepEqual(
          ids(envelope).sort(),
          JOURNAL.filter(([, timestamp]) => keeps(timestamp, expected)).map(([id]) => id).sort(),
        );
        if (flag === "--since") assert.equal(envelope.since, expected, "the parsed cutoff is echoed");
      });
    }
  });

  describe(`${flag} rejects a day that does not exist`, () => {
    for (const value of REJECTED) {
      it(`${flag} ${value}`, async () => {
        const result = await cutoff(value);
        assert.equal(result.code, 1, `exit ${result.code}, stdout ${result.stdout.trim()}`);
        assert.equal(JSON.parse(result.stderr).error, `Invalid ${flag} value "${value}".`);
      });
    }
  });
}

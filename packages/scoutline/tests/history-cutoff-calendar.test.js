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
 *     unpadded spellings of Feb 30.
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
// `[value, expected cutoff]`. `null` pins acceptance only: the unpadded
// spelling is host-local time under V8's legacy parser, a timezone policy
// this check stays out of.
const ACCEPTED = [
  ["2026-02-28", Date.UTC(2026, 1, 28)],
  ["2026-03-02", MAR_2],
  ["2026-03-02T00:00:00Z", MAR_2],
  ["2026-03-01T23:00:00-08:00", MAR_2 + 7 * 3_600_000],
  [String(MAR_2), MAR_2],
  ["2024-02-29", Date.UTC(2024, 1, 29)],
  ["2000-02-29", Date.UTC(2000, 1, 29)],
  ["2026-2-28", null],
];
const REJECTED = [
  "2026-02-30",
  "2026-02-29",
  "2026-04-31",
  "1900-02-29",
  "2026-02-30T00:00:00Z",
  "2026-2-30",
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
        if (expected === null) return;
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

/**
 * Regression for #341 — an archive filter flag named without a value is
 * rejected instead of silently running the default — and for its follow-ups
 * #412, #414, #416 and #410, the other ways an archive flag reached transport
 * without doing what was asked.
 *
 * #341: `archive cdx --limit/--from/--to/--status` and `archive get --at` take a
 * value. The archive parser records a valueless flag as `true`, and the #263
 * seam makes `--flag=` and `--flag ""` that same valueless form. The handler
 * used to drop `true`, so `--limit` queried with `limit=50`,
 * `--from/--to/--status` queried unfiltered, and `--at` looked up and
 * replayed the best capture — exit 0 each time. The parser keeps only the
 * last occurrence of a repeated flag, so in `--limit --limit 2` the later
 * value hid the valueless `--limit`.
 *
 * #412: the shared `--timeout` and diff's `--since` had the same hole. In
 * `--timeout --timeout 300` and `--since --since 30d` the valid repeat hid
 * the occurrence without a value, and the request was sent.
 *
 * #414: a whitespace-only CDX filter was forwarded as supplied: `--from " "`
 * queried with `from=+`, `--status " "` with a blank status filter.
 *
 * #416: `--from`/`--to` took any nonblank value, so `--from banana` was sent
 * as `from=banana`. The CDX server documents both as a 1 to 14 digit
 * timestamp; `--status` is any filter it takes as a regex, such as `2..`.
 *
 * #410: under SCOUTLINE_STRICT_FLAGS a flag of another archive subcommand
 * passed the gate, which listed all three subcommands' flags, and the
 * selected subcommand dropped it: `archive get <url> --limit 5` looked up and
 * replayed the best capture. The gate now reads the subcommand the way
 * dispatch does, options before it included.
 *
 * Each row spawns the built `bin/scoutline.js` with the synthetic Wayback
 * transport in `helpers/archive-transport.mjs`, a throwaway HOME and its own
 * config, cache and artifact dirs. The transport writes the exact URL of every
 * request, so a row pins the parameters that left the process. A rejected row
 * needs an empty log; the control rows in the same flag mode show that log is
 * live. Every row runs in the default flag mode and under SCOUTLINE_STRICT_FLAGS.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "bin", "scoutline.js");
const TRANSPORT = join(HERE, "helpers", "archive-transport.mjs");

const SCRATCH = await mkdtemp(join(tmpdir(), "scoutline-archive-flags-"));
after(() => rm(SCRATCH, { recursive: true, force: true }));

const PAGE = "https://example.com/";
const CAPTURE = "20230101000000";
const CDX_BASE = {
  url: PAGE,
  output: "json",
  fl: "timestamp,statuscode,length,digest,original",
};
const AVAILABLE = `https://archive.org/wayback/available?${new URLSearchParams({ url: PAGE })}`;
const replay = (timestamp) => `https://web.archive.org/web/${timestamp}id_/${PAGE}`;
const TIMESTAMP_HINT = "Use a Wayback timestamp such as 2020 or 20200101.";
const LIMIT_HINT = "Must be an integer between 1 and 10000.";
const AT_HINT = 'Allowed values: "best" or a 4 to 14 digit timestamp (YYYYMMDDhhmmss).';
/**
 * [flag, the hint of its "requires a value" error, a repeat whose valid
 * occurrences must not hide the valueless one].
 */
const CDX_FILTERS = [
  ["--limit", LIMIT_HINT, ["--limit", "--limit", "2"]],
  ["--from", TIMESTAMP_HINT, ["--from=", "--from", "2020"]],
  ["--to", TIMESTAMP_HINT, ["--to", "", "--to", "2021"]],
  ["--status", "Use an HTTP status code such as 200.", ["--status", "200", "--status", "--status=404"]],
];
/** The hint of each CDX filter's "requires a value" error. */
const HINT = Object.fromEntries(CDX_FILTERS.map(([flag, hint]) => [flag, hint]));
const TIMEOUT_HINT = "Must be a positive integer number of milliseconds.";
const SINCE_HINT = "Use an ISO date (2026-08-01), ISO datetime (2026-08-01T12:00:00Z), or duration (30d).";
const SINCE_REQUIRED = [
  "--since is required for archive diff.",
  "Example: scoutline archive diff https://example.com --since 2026-08-01",
];
const STRICT_HELP =
  'Run "scoutline archive --help" for the accepted flags, or unset SCOUTLINE_STRICT_FLAGS to restore lenient flag handling.';
/** The strict-mode rejection of `flag`, which the selected subcommand does not read. */
const unknownFlag = (flag) => [
  `unknown flag "${flag}" for command "archive" (SCOUTLINE_STRICT_FLAGS is enabled)`,
  STRICT_HELP,
];
const cdxUrl = (params) => `https://web.archive.org/cdx/search/cdx?${new URLSearchParams(params)}`;
const DIFF_CDX = { ...CDX_BASE, to: "20230601000000", filter: "statuscode:200", limit: "-100" };
/** The three requests of `archive diff <PAGE> --since 2023-06-01`. */
const DIFF_REQUESTS = [cdxUrl(DIFF_CDX), replay(CAPTURE), PAGE];
/** argv as typed, with an empty token shown as `""`. */
const spell = (argv) => argv.map((token) => (token === "" ? '""' : token)).join(" ");
/** The spellings of a flag whose value is missing or empty. */
const empty = (flag) => [[flag], [`${flag}=`], [flag, ""]];

let seq = 0;
/**
 * One compiled `archive` run in a fresh HOME. `exit` is the exit code the row
 * expects (a killed or timed-out child reports null). Returns stdout, the
 * parsed error envelope and the URLs the transport was asked for.
 */
async function run(args, { strict, exit }) {
  const home = join(SCRATCH, `home-${seq++}`);
  const traffic = join(home, "traffic.log");
  await mkdir(home, { recursive: true });
  await writeFile(traffic, "");
  const { stdout, stderr, code = 0 } = await execFileP(
    process.execPath,
    ["--import", TRANSPORT, BIN, "archive", ...args],
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        SCOUTLINE_CONFIG_DIR: join(home, "config"),
        SCOUTLINE_CACHE_DIR: join(home, "cache"),
        SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
        SCOUTLINE_TEST_TRAFFIC: traffic,
        ...(strict ? { SCOUTLINE_STRICT_FLAGS: "1" } : {}),
      },
      timeout: 30_000,
    },
  ).catch((error) => error);
  const requests = (await readFile(traffic, "utf8")).split("\n").filter(Boolean);
  assert.equal(
    code,
    exit,
    `child exit code (null means killed or timed out)\nrequests ${JSON.stringify(requests)}\n${stdout}${stderr}`,
  );
  return { stdout, error: exit === 0 ? undefined : JSON.parse(stderr), requests };
}

/** The run exits 1 with a `VALIDATION_ERROR` carrying `[message, hint]`, and no request left the process. */
async function assertRejected(args, [message, help], strict) {
  const { error, requests } = await run(args, { strict, exit: 1 });
  assert.deepEqual([error.code, error.error, error.help], ["VALIDATION_ERROR", message, help]);
  assert.deepEqual(requests, [], "no request left the process");
}

/** The query parameters of the run's single CDX request. */
function cdxParams(requests) {
  const [request] = requests;
  assert.equal(requests.length, 1, "one CDX request");
  assert.match(request, /^https:\/\/web\.archive\.org\/cdx\/search\/cdx\?/);
  return Object.fromEntries(new URL(request).searchParams);
}

/** The query parameters of a diff run's CDX request, first of its three requests. */
function diffParams(requests) {
  assert.deepEqual(requests.slice(1), [replay(CAPTURE), PAGE], "the replay, then the live page");
  assert.match(requests[0], /^https:\/\/web\.archive\.org\/cdx\/search\/cdx\?/);
  return Object.fromEntries(new URL(requests[0]).searchParams);
}

for (const [mode, strict] of [["default", false], ["strict", true]]) {
  const title = (what) => `${mode} flags: ${what}`;

  for (const [flag, hint] of CDX_FILTERS) {
    for (const argv of empty(flag)) {
      test(title(`cdx rejects \`${spell(argv)}\` before any request`), async () => {
        await assertRejected(["cdx", PAGE, ...argv], [`${flag} requires a value.`, hint], strict);
      });
    }
  }
  for (const argv of empty("--at")) {
    test(title(`get rejects \`${spell(argv)}\` before any request`), async () => {
      await assertRejected(["get", PAGE, ...argv], ["--at requires a value.", AT_HINT], strict);
    });
  }

  // The parser keeps the last occurrence of a repeated flag: a valueless
  // occurrence must still reject, wherever it sits among valid ones.
  for (const [flag, hint, repeated] of CDX_FILTERS) {
    test(title(`cdx rejects \`${spell(repeated)}\`: a later value does not hide a valueless ${flag}`), async () => {
      await assertRejected(["cdx", PAGE, ...repeated], [`${flag} requires a value.`, hint], strict);
    });
  }
  test(title("get rejects `--at= --at best`: a later value does not hide a valueless --at"), async () => {
    await assertRejected(["get", PAGE, "--at=", "--at", "best"], ["--at requires a value.", AT_HINT], strict);
  });
  test(title("cdx rejects `--limit 2 --limit`: an earlier value does not heal a valueless --limit"), async () => {
    await assertRejected(["cdx", PAGE, "--limit", "2", "--limit"], ["--limit requires a value.", LIMIT_HINT], strict);
  });
  test(title("get rejects `--at best --at=`: an earlier value does not heal a valueless --at"), async () => {
    await assertRejected(["get", PAGE, "--at", "best", "--at="], ["--at requires a value.", AT_HINT], strict);
  });
  test(title("cdx rejects a run with valueless `--from --to --status`"), async () => {
    const { error, requests } = await run(["cdx", PAGE, "--from", "--to", "--status"], {
      strict,
      exit: 1,
    });
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.match(error.error, /^--(from|to|status) requires a value\.$/);
    assert.deepEqual(requests, [], "no request left the process");
  });

  test(title("cdx without flags still queries with the default limit=50"), async () => {
    const { requests } = await run(["cdx", PAGE], { strict, exit: 0 });
    assert.deepEqual(cdxParams(requests), { ...CDX_BASE, limit: "50" });
  });
  test(title("cdx forwards valid filters and limit in the space and the equals form"), async () => {
    const { requests } = await run(
      ["cdx", PAGE, "--from", "2020", "--to=2021", "--status", "200", "--limit=2"],
      { strict, exit: 0 },
    );
    assert.deepEqual(cdxParams(requests), {
      ...CDX_BASE,
      from: "2020",
      to: "2021",
      filter: "statuscode:200",
      limit: "2",
    });
  });
  test(title("cdx keeps the last of repeated valid flags (`--from 2020 --from 2021 --limit 5 --limit=2`)"), async () => {
    const { requests } = await run(
      ["cdx", PAGE, "--from", "2020", "--from", "2021", "--limit", "5", "--limit=2"],
      { strict, exit: 0 },
    );
    assert.deepEqual(cdxParams(requests), { ...CDX_BASE, from: "2021", limit: "2" });
  });
  test(title("get without --at still looks up the best capture and replays it"), async () => {
    const { requests } = await run(["get", PAGE], { strict, exit: 0 });
    assert.deepEqual(requests, [AVAILABLE, replay(CAPTURE)]);
  });
  test(title("get `--at best` makes the same two requests"), async () => {
    const { requests } = await run(["get", PAGE, "--at", "best"], { strict, exit: 0 });
    assert.deepEqual(requests, [AVAILABLE, replay(CAPTURE)]);
  });
  test(title("get `--at <timestamp>` replays that capture without the lookup"), async () => {
    const { requests } = await run(["get", PAGE, "--at", "20220501120000"], { strict, exit: 0 });
    assert.deepEqual(requests, [replay("20220501120000")]);
  });
  test(title("get keeps the last of `--at 20220501120000 --at best`: lookup, then replay"), async () => {
    const { requests } = await run(["get", PAGE, "--at", "20220501120000", "--at", "best"], { strict, exit: 0 });
    assert.deepEqual(requests, [AVAILABLE, replay(CAPTURE)]);
  });
  test(title("get keeps the last of `--at best --at=20220501120000`: replay without the lookup"), async () => {
    const { requests } = await run(["get", PAGE, "--at", "best", "--at=20220501120000"], { strict, exit: 0 });
    assert.deepEqual(requests, [replay("20220501120000")]);
  });
  test(title("`--help` still prints the options and sends nothing"), async () => {
    const { stdout, requests } = await run(["--help"], { strict, exit: 0 });
    assert.match(stdout, /--limit <number>/);
    assert.deepEqual(requests, []);
  });
  test(title("`--help` still wins over a valueless flag (`--limit --help`)"), async () => {
    const { stdout, requests } = await run(["cdx", PAGE, "--limit", "--help"], { strict, exit: 0 });
    assert.match(stdout, /--limit <number>/);
    assert.deepEqual(requests, []);
  });
  test(title("`--help` still wins over `--limit --limit 2`"), async () => {
    const { stdout, requests } = await run(["cdx", PAGE, "--limit", "--limit", "2", "--help"], {
      strict,
      exit: 0,
    });
    assert.match(stdout, /--limit <number>/);
    assert.deepEqual(requests, []);
  });
  test(title("an invalid --limit value keeps its error"), async () => {
    await assertRejected(["cdx", PAGE, "--limit", "abc"], ["Invalid --limit: must be a positive integer."], strict);
  });
  test(title("an out-of-range --limit value keeps its error"), async () => {
    await assertRejected(["cdx", PAGE, "--limit", "0"], ["--limit must be between 1 and 10000, got 0."], strict);
  });
  test(title("an invalid --at timestamp keeps its error"), async () => {
    await assertRejected(["get", PAGE, "--at", "banana"], ['Invalid --at timestamp: "banana".', AT_HINT], strict);
  });

  // #412: the parser keeps the last occurrence, so a valid repeat used to
  // hide an earlier one without a value.
  for (const [argv, flag, hint] of [
    [["cdx", PAGE, "--timeout", "--timeout", "300"], "--timeout", TIMEOUT_HINT],
    [["cdx", PAGE, "--timeout=", "--timeout", "300"], "--timeout", TIMEOUT_HINT],
    [["get", PAGE, "--timeout", "--timeout", "300"], "--timeout", TIMEOUT_HINT],
    [["diff", PAGE, "--since", "30d", "--timeout", "--timeout", "300"], "--timeout", TIMEOUT_HINT],
    [["diff", PAGE, "--since", "--since", "30d"], "--since", SINCE_HINT],
    [["diff", PAGE, "--since=", "--since", "30d"], "--since", SINCE_HINT],
  ]) {
    test(title(`(#412) ${argv[0]} rejects \`${spell(argv)}\`: a later value does not hide a valueless ${flag}`), async () => {
      await assertRejected(argv, [`${flag} requires a value.`, hint], strict);
    });
  }
  test(title("(#412) cdx rejects `--timeout 300 --timeout`: an earlier value does not heal a valueless --timeout"), async () => {
    await assertRejected(["cdx", PAGE, "--timeout", "300", "--timeout"], ["--timeout requires a value.", TIMEOUT_HINT], strict);
  });
  test(title("(#412) diff keeps the error of `--since 30d --since`"), async () => {
    await assertRejected(["diff", PAGE, "--since", "30d", "--since"], SINCE_REQUIRED, strict);
  });
  test(title("(#412) diff without --since keeps its error"), async () => {
    await assertRejected(["diff", PAGE], SINCE_REQUIRED, strict);
  });
  test(title("(#412) cdx keeps the error of an invalid --timeout value"), async () => {
    await assertRejected(["cdx", PAGE, "--timeout", "abc"], ['Invalid --timeout: "abc".', TIMEOUT_HINT], strict);
  });
  test(title("(#412) cdx accepts `--timeout 300 --timeout 500`: every repetition valid"), async () => {
    const { requests } = await run(["cdx", PAGE, "--timeout", "300", "--timeout", "500"], { strict, exit: 0 });
    assert.deepEqual(cdxParams(requests), { ...CDX_BASE, limit: "50" });
  });
  test(title("(#412) diff accepts `--since 30d --timeout 300`"), async () => {
    const { to, ...params } = diffParams((await run(["diff", PAGE, "--since", "30d", "--timeout", "300"], { strict, exit: 0 })).requests);
    assert.match(to, /^\d{14}$/, "the boundary is thirty days ago");
    assert.deepEqual(params, { ...CDX_BASE, filter: "statuscode:200", limit: "-100" });
  });
  test(title("(#412) diff keeps the last of `--since 30d --since 2023-06-01`"), async () => {
    const { requests } = await run(["diff", PAGE, "--since", "30d", "--since", "2023-06-01"], { strict, exit: 0 });
    assert.deepEqual(requests, DIFF_REQUESTS);
  });
  test(title("(#412) `--help` still wins over `--since --since 30d`"), async () => {
    const { stdout, requests } = await run(["diff", PAGE, "--since", "--since", "30d", "--help"], { strict, exit: 0 });
    assert.match(stdout, /--since <date\|duration>/);
    assert.deepEqual(requests, []);
  });
  test(title("(#412) `--help` still wins over `--timeout --timeout 300`"), async () => {
    const { stdout, requests } = await run(["get", PAGE, "--timeout", "--timeout", "300", "--help"], {
      strict,
      exit: 0,
    });
    assert.match(stdout, /--timeout <ms>/);
    assert.deepEqual(requests, []);
  });

  // #414: a whitespace-only filter is no filter. It was forwarded as supplied.
  for (const [flag, blank] of [["--from", " "], ["--to", " "], ["--status", " "], ["--from", "\t"]]) {
    test(title(`(#414) cdx rejects a whitespace-only \`${flag} ${JSON.stringify(blank)}\``), async () => {
      await assertRejected(["cdx", PAGE, flag, blank], [`${flag} requires a value.`, HINT[flag]], strict);
    });
  }
  test(title("(#414) cdx rejects a whitespace-only equals form (`--to= `)"), async () => {
    await assertRejected(["cdx", PAGE, "--to= "], ["--to requires a value.", HINT["--to"]], strict);
  });
  for (const [argv, rejected] of [
    [["--from", " ", "--from", "2020"], ["--from requires a value.", HINT["--from"]]],
    [["--from", "2020", "--from", " "], ["--from requires a value.", HINT["--from"]]],
  ]) {
    test(title(`(#414) cdx rejects \`${spell(argv)}\`: a repeat does not hide a whitespace-only filter`), async () => {
      await assertRejected(["cdx", PAGE, ...argv], rejected, strict);
    });
  }

  // #416: --from/--to carry the CDX server's timestamp, a prefix of 1 to 14
  // digits. --status is any nonblank filter it takes as a regex. The anchors
  // are exact: JavaScript's `$` matches only at the end of the input, so a
  // digit prefix with a trailing line terminator is not a timestamp either.
  for (const [flag, value] of [
    ["--from", "banana"],
    ["--to", "banana"],
    ["--from", "2020-01-01"],
    ["--from", "123456789012345"],
    ["--from", "٢٠٢٠"],
    ["--from", "2020\n"],
  ]) {
    test(title(`(#416) cdx rejects \`${flag} ${JSON.stringify(value)}\``), async () => {
      await assertRejected(["cdx", PAGE, flag, value], [`Invalid ${flag} timestamp: "${value}".`, HINT[flag]], strict);
    });
  }
  test(title("(#416) cdx rejects `--from banana --from 2020`: a later value does not hide a malformed --from"), async () => {
    await assertRejected(
      ["cdx", PAGE, "--from", "banana", "--from", "2020"],
      ['Invalid --from timestamp: "banana".', HINT["--from"]],
      strict,
    );
  });
  test(title("(#416) cdx forwards 1 and 14 digit timestamps (`--from 2 --to 20231231235959`)"), async () => {
    const { requests } = await run(["cdx", PAGE, "--from", "2", "--to", "20231231235959"], { strict, exit: 0 });
    assert.deepEqual(cdxParams(requests), { ...CDX_BASE, from: "2", to: "20231231235959", limit: "50" });
  });
  test(title("(#416) cdx forwards 6 and 12 digit timestamps (`--from=202001 --to 202312312359`)"), async () => {
    const { requests } = await run(["cdx", PAGE, "--from=202001", "--to", "202312312359"], { strict, exit: 0 });
    assert.deepEqual(cdxParams(requests), { ...CDX_BASE, from: "202001", to: "202312312359", limit: "50" });
  });
  for (const status of ["2..", "200|301"]) {
    test(title(`(#416) cdx forwards the status filter \`${status}\` as supplied`), async () => {
      const { requests } = await run(["cdx", PAGE, "--status", status], { strict, exit: 0 });
      assert.deepEqual(cdxParams(requests), { ...CDX_BASE, filter: `statuscode:${status}`, limit: "50" });
    });
  }

  // #410: strict mode checks each flag against the subcommand that reads it,
  // also when options come before the subcommand. Without strict flags the
  // subcommand still drops the flag and runs.
  for (const [flag, argv, sent] of [
    ["--limit", ["get", PAGE, "--limit", "5"], [AVAILABLE, replay(CAPTURE)]],
    ["--limit", ["get", PAGE, "--limit=5"], [AVAILABLE, replay(CAPTURE)]],
    ["--at", ["cdx", PAGE, "--at", "2020"], [cdxUrl({ ...CDX_BASE, limit: "50" })]],
    ["--from", ["diff", PAGE, "--since", "2023-06-01", "--from", "2020"], DIFF_REQUESTS],
    ["--limit", ["--limit", "5", "get", PAGE], [AVAILABLE, replay(CAPTURE)]],
    ["--at", ["--at", "2020", "cdx", PAGE], [cdxUrl({ ...CDX_BASE, limit: "50" })]],
  ]) {
    test(title(`(#410) \`${argv.join(" ")}\`: ${strict ? "rejected, that subcommand does not read it" : "runs as before, the flag dropped"}`), async () => {
      if (strict) return assertRejected(argv, unknownFlag(flag), strict);
      const { requests } = await run(argv, { strict, exit: 0 });
      assert.deepEqual(requests, sent);
    });
  }
  test(title("(#410) every subcommand reads `--timeout`, also before the subcommand"), async () => {
    for (const [argv, sent] of [
      [["--timeout", "300", "cdx", PAGE], [cdxUrl({ ...CDX_BASE, limit: "50" })]],
      [["--timeout", "300", "get", PAGE], [AVAILABLE, replay(CAPTURE)]],
      [["--timeout", "300", "diff", PAGE, "--since", "2023-06-01"], DIFF_REQUESTS],
    ]) {
      const { requests } = await run(argv, { strict, exit: 0 });
      assert.deepEqual(requests, sent, spell(argv));
    }
  });
  test(title("(#410) `--raw` stays a global option of `get`, before or after the subcommand"), async () => {
    for (const argv of [["--raw", "get", PAGE], ["get", PAGE, "--raw"]]) {
      const { stdout, requests } = await run(argv, { strict, exit: 0 });
      // #444: the raw replay is byte-exact, so the row's flag-handling
      // assertion observes the served body with no adapter terminator.
      assert.equal(stdout, "<html><body>archived</body></html>", spell(argv));
      assert.deepEqual(requests, [AVAILABLE, replay(CAPTURE)]);
    }
  });
  test(title("(#410) `cdx <url> --raw` keeps its global meaning and runs"), async () => {
    const { requests } = await run(["cdx", PAGE, "--raw"], { strict, exit: 0 });
    assert.deepEqual(cdxParams(requests), { ...CDX_BASE, limit: "50" });
  });
  test(title("(#410) `archive --limit 5` still prints help: no subcommand is selected"), async () => {
    const { stdout, requests } = await run(["--limit", "5"], { strict, exit: 0 });
    assert.match(stdout, /--limit <number>/);
    assert.deepEqual(requests, []);
  });
  test(title("(#410) an unknown subcommand keeps its error"), async () => {
    await assertRejected(
      ["frobnicate", PAGE, "--limit", "5"],
      ['Unknown archive subcommand "frobnicate".', "Valid subcommands: cdx, get, diff."],
      strict,
    );
  });
  // A subcommand named after an inherited property is an unknown one too:
  // the gate must not read it off the prototype chain.
  for (const [argv, name] of [
    [["constructor", PAGE, "--limit", "5"], "constructor"],
    [["toString", PAGE, "--at", "2020"], "toString"],
    [["--from", "2020", "valueOf", PAGE], "valueOf"],
  ]) {
    test(title(`(#410) \`${argv.join(" ")}\` keeps the unknown-subcommand error`), async () => {
      await assertRejected(
        argv,
        [`Unknown archive subcommand "${name}".`, "Valid subcommands: cdx, get, diff."],
        strict,
      );
    });
  }
  for (const argv of [["cdx", "--help"], ["get", "--help"], ["diff", "--help"]]) {
    test(title(`(#410) \`${argv.join(" ")}\` prints help and sends nothing`), async () => {
      const { stdout, requests } = await run(argv, { strict, exit: 0 });
      assert.match(stdout, /^scoutline archive <subcommand>/);
      assert.deepEqual(requests, []);
    });
  }
  test(title("(#410) `--help` says that strict flags reject an option of another subcommand"), async () => {
    const { stdout, requests } = await run(["--help"], { strict, exit: 0 });
    assert.match(
      stdout,
      /With SCOUTLINE_STRICT_FLAGS\s+set, an option of another subcommand is rejected instead of ignored\./,
    );
    assert.deepEqual(requests, []);
  });
}

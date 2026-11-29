/**
 * Regression for #341 — an archive filter flag named without a value is
 * rejected instead of silently running the default.
 *
 * `archive cdx --limit/--from/--to/--status` and `archive get --at` take a
 * value. The archive parser records a valueless flag as `true`, and the #263
 * seam makes `--flag=` and `--flag ""` that same valueless form. The handler
 * used to drop `true`, so `--limit` queried with `limit=50`,
 * `--from/--to/--status` queried unfiltered, and `--at` looked up and
 * replayed the best capture — exit 0 each time. The parser keeps only the
 * last occurrence of a repeated flag, so in `--limit --limit 2` the later
 * value hid the valueless `--limit`.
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
}

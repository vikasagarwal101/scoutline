/**
 * Fake Firecrawl transport for the compiled crawl create-lock rows (#334).
 *
 * Loaded with `--import`, so the built CLI's `fetch` never leaves the
 * process. Each crawl request appends `<role> <event> [id]` to the ledger
 * named by `SCOUTLINE_TEST_LEDGER`. Processes share that file, so the order
 * of the lines is the programs' own. `role` is `SCOUTLINE_TEST_ROLE`, and a
 * created job is `job-<role>-<n>`.
 *
 * The server is the directory named by `SCOUTLINE_TEST_ROOT`, shared by
 * every process pointed at it:
 *
 *   `release`   With `SCOUTLINE_TEST_HOLD=1`, a create POST is answered only
 *               once this exists. That keeps the creator inside the create
 *               lock, before it has persisted the job.
 *   `created`   Written when a create POST arrives: `{ id, body }`.
 *   `complete`  Until this exists every poll answers `scraping`. Once it
 *               does, `completed` with one page that names the job.
 *   `vanish`    Holds the id of a job the server has dropped: every poll of
 *               that job answers 404.
 *
 * With `SCOUTLINE_TEST_ACTIVE=matching`, `/crawl/active` lists a created
 * job while it is still running and echoes its create body as `options`,
 * as the live API does. Any other value lists nothing.
 *
 * Wait witness: the create lock is an exclusive `open(path, "wx")` on
 * `<cache>/crawl/<hash>.lock`. A refused one is logged as `lock-contended`
 * and a granted one as `lock-acquired`.
 *
 * The after-command quota probe (`/v2/team/credit-usage`) is answered and
 * is not part of these rows.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const ROOT = process.env.SCOUTLINE_TEST_ROOT;
const ROLE = process.env.SCOUTLINE_TEST_ROLE;
const API = "api.firecrawl.dev/v2";
const CRAWL = `${API}/crawl`;
const file = (name) => path.join(ROOT, name);
const log = (event, id) => {
  appendFileSync(process.env.SCOUTLINE_TEST_LEDGER, `${ROLE} ${event}${id ? ` ${id}` : ""}\n`);
};

// The compiled lock code reads `open` off the module namespace, which is a
// snapshot of this object.
const lockDir = path.join(process.env.SCOUTLINE_CACHE_DIR, "crawl") + path.sep;
const isCreateLock = (target) => String(target).startsWith(lockDir) && String(target).endsWith(".lock");
const open = fsp.open;
fsp.open = async (target, flags, ...rest) => {
  if (!isCreateLock(target)) return open.call(fsp, target, flags, ...rest);
  try {
    const handle = await open.call(fsp, target, flags, ...rest);
    log("lock-acquired");
    return handle;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    log("lock-contended");
    throw error;
  }
};
syncBuiltinESMExports();

async function waitFor(name) {
  for (const deadline = Date.now() + 20_000; !existsSync(file(name)); ) {
    if (Date.now() > deadline) throw new Error(`gate ${name} never opened`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

let distinctLists = 0;
function activeCrawls() {
  if (existsSync(file("distinct"))) {
    const { body: { url, ...options } } = JSON.parse(readFileSync(file("created"), "utf8"));
    return [{ id: `job-distinct-${++distinctLists}`, url, createdAt: new Date().toISOString(), options }];
  }
  if (existsSync(file("cycle"))) {
    const ids = JSON.parse(readFileSync(file("cycle"), "utf8"));
    const { body: { url, ...options } } = JSON.parse(readFileSync(file("created"), "utf8"));
    return ids.map((id) => ({ id, url, createdAt: new Date().toISOString(), options }));
  }
  if (process.env.SCOUTLINE_TEST_ACTIVE !== "matching" || !existsSync(file("created"))) return [];
  if (existsSync(file("complete"))) return [];
  const { id, body: { url, ...options } } = JSON.parse(readFileSync(file("created"), "utf8"));
  return [{ id, url, createdAt: new Date().toISOString(), options }];
}

let creates = 0;
let cyclePolls = 0;
/** Read per request: a row sets it while the processes are polling. */
const vanished = () => (existsSync(file("vanish")) ? readFileSync(file("vanish"), "utf8") : null);
globalThis.fetch = async (raw, init) => {
  const { host, pathname } = new URL(String(raw));
  const key = host + pathname;
  if (key === `${CRAWL}/active`) {
    log("active");
    return Response.json({ success: true, crawls: activeCrawls() });
  }
  if (key === CRAWL && init?.method === "POST") {
    const id = `job-${ROLE}-${++creates}`;
    log("create", id);
    writeFileSync(file("created"), JSON.stringify({ id, body: JSON.parse(init.body) }));
    if (ROLE === "actor" && existsSync(file("race-owner"))) {
      const dir = path.join(process.env.SCOUTLINE_CACHE_DIR, "crawl");
      const lock = readdirSync(dir).find((name) => name.endsWith(".lock"));
      const hash = lock.slice(0, -5);
      writeFileSync(path.join(dir, `${hash}.json`), JSON.stringify({ requestId: "job-other-owner", identityHash: hash, createdAt: new Date().toISOString(), status: "pending" }), { flag: "wx" });
      log("race-owner", "job-other-owner");
    }
    if (process.env.SCOUTLINE_TEST_HOLD === "1") await waitFor("release");
    return Response.json({ success: true, id });
  }
  if (key.startsWith(`${CRAWL}/`)) {
    const id = key.slice(CRAWL.length + 1);
    log("poll", id);
    if (existsSync(file("race-owner")) && id === "job-other-owner") return new Response(null, { status: 404 });
    if (existsSync(file("distinct")) && (id === "job-seeder-1" || id.startsWith("job-distinct-"))) {
      if (++cyclePolls > 4) {
        log("cycle-limit", id);
        return new Response(null, { status: 500 });
      }
      return new Response(null, { status: 404 });
    }
    if (existsSync(file("cycle")) && JSON.parse(readFileSync(file("cycle"), "utf8")).includes(id)) {
      if (existsSync(file(`hold-cycle-${ROLE}`)) && readFileSync(file(`hold-cycle-${ROLE}`), "utf8") === id) {
        log("cycle-held", id);
        await waitFor(`release-cycle-${ROLE}`);
      }
      if (++cyclePolls > 4) {
        log("cycle-limit", id);
        return new Response(null, { status: 500 });
      }
      return new Response(null, { status: 404 });
    }
    if (existsSync(file(`terminal-${ROLE}`)) && readFileSync(file(`terminal-${ROLE}`), "utf8") === id) {
      log("terminal-held", id);
      await waitFor(`release-terminal-${ROLE}`);
      return Response.json({ success: true, status: "completed", data: [{ markdown: `# ${id}`, metadata: { sourceURL: "https://offline.test/page" } }] });
    }
    if (vanished() === id) {
      if (existsSync(file(`delay-404-${ROLE}`))) {
        log("404-held", id);
        await waitFor(`release-404-${ROLE}`);
      }
      return new Response(null, { status: 404 });
    }
    const done = existsSync(file("complete"));
    return Response.json(done
      ? { success: true, status: "completed", data: [{ markdown: `# ${id}`, metadata: { sourceURL: "https://offline.test/page" } }] }
      : { success: true, status: "scraping" });
  }
  if (key === `${API}/team/credit-usage`) {
    return Response.json({ success: true, data: { remainingCredits: 500 } });
  }
  log("unexpected", key);
  throw new Error(`unexpected synthetic transport request: ${key}`);
};

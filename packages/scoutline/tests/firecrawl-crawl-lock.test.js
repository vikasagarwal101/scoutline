/**
 * Compiled-CLI regression for the Firecrawl crawl create lock (#334).
 *
 * `crawl --provider firecrawl` resumes a persisted running job and runs
 * list-active → create → persist behind a per-request file lock, so two
 * identical invocations do not both POST a job. The waiter read its state
 * file BEFORE waiting. Admitted, it went straight to the active list,
 * which can leave out a job created moments earlier, and created a second
 * one.
 *
 * Each row runs the built `bin/scoutline.js` as overlapping processes over
 * the fake transport in `./helpers/firecrawl-crawl-lock-transport.mjs`.
 * They share one disposable cache root, which holds the crawl state and
 * the create lock. Every other store is separate per process: HOME,
 * config (so watch and investigation records), artifacts and history.
 *
 * The rows advance on ledger lines, never on a timer. The creator is held
 * inside its lock until the other process has been refused the lock, and no
 * job completes until both have polled. The last row drops the job on the
 * server side, so two runs that resumed it both recreate it under the lock.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const TESTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(TESTS, "bin", "scoutline.js");
const TRANSPORT = join(TESTS, "tests", "helpers", "firecrawl-crawl-lock-transport.mjs");
const ARGS = ["crawl", "https://offline.test", "--provider", "firecrawl", "--no-fallback", "--no-cache", "--depth", "2", "--limit", "3"];

const SCRATCH = await mkdtemp(join(tmpdir(), "scoutline-crawl-lock-"));
after(() => rm(SCRATCH, { recursive: true, force: true }));

/** Two compiled crawls over one shared fake server and one shared cache root. */
async function openPair(t) {
  const root = await mkdtemp(join(SCRATCH, "pair-"));
  const ledger = join(root, "ledger");
  await writeFile(ledger, "");
  const children = new Map();
  const stderrOf = {};
  t.after(() => children.forEach((child) => child.kill()));
  const lines = async () => (await readFile(ledger, "utf8")).split("\n").filter(Boolean);
  const report = async () => `ledger:\n${(await lines()).join("\n")}\nstderr:\n${Object.values(stderrOf).join("")}`;
  return {
    root,
    lines,
    /** One crawl. Resolves to `{ code, stdout, stderr }`. `hold` leaves its
     *  create POST unanswered until `release`; `active` selects what
     *  `/crawl/active` lists. */
    start(role, { hold = false, active = "empty" } = {}) {
      const home = join(root, `home-${role}`);
      const env = {
        PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: "C.UTF-8",
        SCOUTLINE_CONFIG_DIR: join(home, "config"),
        SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
        SCOUTLINE_CACHE_DIR: join(root, "cache"),
        FIRECRAWL_API_KEY: "synthetic-firecrawl",
        FIRECRAWL_CRAWL_POLL_INTERVAL_MS: "25",
        SCOUTLINE_TEST_ROOT: root,
        SCOUTLINE_TEST_LEDGER: ledger,
        SCOUTLINE_TEST_ROLE: role,
        SCOUTLINE_TEST_ACTIVE: active,
        ...(hold ? { SCOUTLINE_TEST_HOLD: "1" } : {}),
      };
      return mkdir(home).then(() => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", TRANSPORT, BIN, ...ARGS], { env, stdio: ["ignore", "pipe", "pipe"] });
        children.set(role, child);
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk; });
        child.stderr.on("data", (chunk) => { stderr += chunk; stderrOf[role] = stderr; });
        child.on("error", reject);
        const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code, stdout, stderr });
        });
      }));
    },
    /** Resolves once a ledger line starts with `want` or matches it as a pattern. */
    async see(want) {
      const hit = typeof want === "string" ? (line) => line.startsWith(want) : (line) => want.test(line);
      for (const deadline = Date.now() + 15_000; ; await delay(10)) {
        if ((await lines()).some(hit)) return;
        if (Date.now() > deadline) throw new Error(`never saw "${want}"\n${await report()}`);
      }
    },
    open: (gate, text = "") => writeFile(join(root, gate), text),
    kill: (role) => children.get(role).kill("SIGKILL"),
  };
}

/** Per role, the non-poll events in order with repeats collapsed, and the
 *  polled job ids. `creates` is every create POST as `<role> <id>`. */
function readLedger(raw) {
  const lines = raw.map((line) => {
    const [role, event, id] = line.split(" ");
    return { role, event, id };
  });
  const ofRole = (role) => lines.filter((line) => line.role === role);
  const events = (role) => ofRole(role)
    .filter((line) => line.event !== "poll")
    .map((line) => [line.event, line.id].filter(Boolean).join(" "))
    .filter((event, index, all) => event !== all[index - 1]);
  return {
    events,
    creates: lines.filter((line) => line.event === "create").map((line) => `${line.role} ${line.id}`),
    polled: (role) => [...new Set(ofRole(role).filter((line) => line.event === "poll").map((line) => line.id))],
    stray: lines.filter((line) => line.event === "unexpected").length,
  };
}

const pages = (run) => JSON.parse(run.stdout).pages.map((page) => page.content);

/** Both crawls exited 0 and the fake server was asked nothing outside its model. */
function settled(runs, ledger) {
  assert.deepEqual(runs.map((run) => run.code), [0, 0],
    `child exit codes (null means killed or timed out)\n${runs.map((run) => run.stderr).join("")}`);
  assert.equal(ledger.stray, 0, "no request outside the fake server's model");
}

/** The creator is held inside the create lock until the other process has
 *  been refused that lock, then both poll the one job. */
async function overlap(t, active) {
  const pair = await openPair(t);
  const winner = pair.start("winner", { hold: true, active });
  await pair.see("winner create");
  const waiter = pair.start("waiter", { active });
  await pair.see("waiter lock-contended");
  await pair.open("release");
  await pair.see("waiter poll");
  await pair.open("complete");
  const runs = await Promise.all([winner, waiter]);
  return { runs, ledger: readLedger(await pair.lines()) };
}

test("a waiting Firecrawl crawl resumes the job the lock holder persisted instead of creating one, even when /crawl/active is empty (#334)", async (t) => {
  const { runs: [winner, waiter], ledger } = await overlap(t, "empty");
  settled([winner, waiter], ledger);
  assert.deepEqual(ledger.events("winner").slice(0, 3), ["lock-acquired", "active", "create job-winner-1"]);
  assert.deepEqual(ledger.events("waiter").slice(0, 2), ["lock-contended", "lock-acquired"],
    "the waiter resumes the persisted job: no active listing, no create POST");
  assert.deepEqual(ledger.creates, ["winner job-winner-1"]);
  assert.deepEqual(ledger.events("waiter").filter((event) => event === "active" || event.startsWith("create")), []);
  assert.deepEqual([winner, waiter].map(pages), [["# job-winner-1"], ["# job-winner-1"]]);
  assert.deepEqual([ledger.polled("winner"), ledger.polled("waiter")], [["job-winner-1"], ["job-winner-1"]]);
});

test("control: the same overlap sends one create POST when /crawl/active lists the holder's job", async (t) => {
  const { runs: [winner, waiter], ledger } = await overlap(t, "matching");
  settled([winner, waiter], ledger);
  assert.deepEqual(ledger.events("waiter").slice(0, 2), ["lock-contended", "lock-acquired"], "the second invocation waited for the lock");
  assert.deepEqual(ledger.creates, ["winner job-winner-1"]);
  assert.deepEqual([winner, waiter].map(pages), [["# job-winner-1"], ["# job-winner-1"]]);
});

test("control: a crawl that finds the running job already persisted resumes it without the lock, a listing or a create", async (t) => {
  const pair = await openPair(t);
  const first = pair.start("first");
  await pair.see("first poll");
  const second = pair.start("second");
  await pair.see("second poll");
  await pair.open("complete");
  const runs = [await first, await second];
  const ledger = readLedger(await pair.lines());
  settled(runs, ledger);
  assert.deepEqual(ledger.events("second").filter((event) => event === "active" || event.startsWith("create")), [], "state present up front: no listing or create");
  assert.deepEqual(runs.map(pages), [["# job-first-1"], ["# job-first-1"]]);
});

test("control: a crawl started after the first job completed and its state was dropped still creates its own job", async (t) => {
  const pair = await openPair(t);
  const first = pair.start("first", { active: "matching" });
  await pair.see("first poll");
  await pair.open("complete");
  const firstRun = await first; // exited, so its completed job's state is gone
  const second = await pair.start("second", { active: "matching" });
  const runs = [firstRun, second];
  const ledger = readLedger(await pair.lines());
  settled(runs, ledger);
  assert.deepEqual(await readdir(join(pair.root, "cache", "crawl")), [], "the completed job left no state");
  assert.deepEqual(ledger.creates, ["first job-first-1", "second job-second-1"]);
  assert.deepEqual([ledger.polled("first"), ledger.polled("second")], [["job-first-1"], ["job-second-1"]]);
  assert.deepEqual(runs.map(pages), [["# job-first-1"], ["# job-second-1"]]);
});

test("after a resumed job vanishes, the runs recreating it share one replacement and never return to the dead job", async (t) => {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll");
  const runs = { a: pair.start("a", { hold: true }), b: pair.start("b", { hold: true }) };
  await pair.see("a poll");
  await pair.see("b poll");
  pair.kill("seeder"); // the run that created the job dies mid-poll
  await pair.open("vanish", "job-seeder-1");
  await pair.see(/^[ab] create /);
  await pair.see(/^[ab] lock-contended/);
  const other = (await pair.lines()).find((line) => /^[ab] lock-contended/.test(line)).split(" ")[0];
  await pair.open("release");
  await pair.see(new RegExp(`^${other} poll job-(?!seeder)`));
  await pair.open("complete");
  const [a, b] = await Promise.all([runs.a, runs.b]);
  const ledger = readLedger(await pair.lines());
  settled([a, b], ledger);
  const maker = other === "a" ? "b" : "a";
  assert.deepEqual(ledger.creates, ["seeder job-seeder-1", `${maker} job-${maker}-1`]);
  assert.deepEqual(ledger.events(maker).slice(0, 3), ["lock-acquired", "active", `create job-${maker}-1`]);
  assert.deepEqual(ledger.events(other).slice(0, 2), ["lock-contended", "lock-acquired"],
    "the other run resumes the replacement: no active listing, no create POST");
  assert.deepEqual(ledger.events(other).filter((event) => event === "active" || event.startsWith("create")), []);
  assert.deepEqual([a, b].map(pages), [[`# job-${maker}-1`], [`# job-${maker}-1`]]);
  assert.deepEqual([ledger.polled("a"), ledger.polled("b")],
    [["job-seeder-1", `job-${maker}-1`], ["job-seeder-1", `job-${maker}-1`]]);
});

test("a delayed stale 404 adopts the persisted successor without another create (#390)", async (t) => {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll");
  await pair.open("delay-404-a");
  await pair.open("delay-404-b");
  const a = pair.start("a");
  const b = pair.start("b");
  await pair.see("a poll job-seeder-1");
  await pair.see("b poll job-seeder-1");
  pair.kill("seeder");
  await pair.open("vanish", "job-seeder-1");
  await pair.see("a 404-held job-seeder-1");
  await pair.see("b 404-held job-seeder-1");
  await pair.open("release-404-a");
  await pair.see("a poll job-a-1");
  await pair.open("release-404-b");
  await pair.see("b poll job-a-1");
  const stateFiles = (await readdir(join(pair.root, "cache", "crawl"))).filter((name) => name.endsWith(".json"));
  assert.equal(stateFiles.length, 1);
  const state = JSON.parse(await readFile(join(pair.root, "cache", "crawl", stateFiles[0]), "utf8"));
  assert.equal(state.requestId, "job-a-1");
  await pair.open("complete");
  const runs = await Promise.all([a, b]);
  const ledger = readLedger(await pair.lines());
  settled(runs, ledger);
  assert.deepEqual(ledger.creates, ["seeder job-seeder-1", "a job-a-1"]);
  assert.deepEqual(runs.map(pages), [["# job-a-1"], ["# job-a-1"]]);
});

test("a delayed terminal result cannot remove a successor's resume record (#390)", async (t) => {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll");
  await pair.open("terminal-old", "job-seeder-1");
  const old = pair.start("old");
  await pair.see("old terminal-held job-seeder-1");
  const next = pair.start("next");
  await pair.see("next poll job-seeder-1");
  pair.kill("seeder");
  await pair.open("vanish", "job-seeder-1");
  await pair.see("next poll job-next-1");
  await pair.open("release-terminal-old");
  const oldRun = await old;
  assert.equal(oldRun.code, 0, oldRun.stderr);
  const files = (await readdir(join(pair.root, "cache", "crawl"))).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1, "successor remains resumable");
  const state = JSON.parse(await readFile(join(pair.root, "cache", "crawl", files[0]), "utf8"));
  assert.equal(state.requestId, "job-next-1");
  await pair.open("complete");
  const nextRun = await next;
  assert.equal(nextRun.code, 0, nextRun.stderr);
  assert.deepEqual(readLedger(await pair.lines()).creates, ["seeder job-seeder-1", "next job-next-1"]);
});

async function adoptedSuccessorThenVanish(t, exhaust) {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll job-seeder-1");
  await pair.open("delay-404-b");
  const a = pair.start("a");
  const b = pair.start("b");
  await pair.see("a poll job-seeder-1");
  await pair.see("b poll job-seeder-1");
  pair.kill("seeder");
  await pair.open("vanish", "job-seeder-1");
  await pair.see("b 404-held job-seeder-1");
  await pair.see("a poll job-a-1");
  await pair.open("release-404-b");
  await pair.see("b poll job-a-1");
  assert.deepEqual(readLedger(await pair.lines()).creates, ["seeder job-seeder-1", "a job-a-1"]);
  pair.kill("a");
  await pair.open("vanish", "job-a-1");
  await pair.see("b poll job-b-1");
  const files = (await readdir(join(pair.root, "cache", "crawl"))).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1);
  assert.equal(JSON.parse(await readFile(join(pair.root, "cache", "crawl", files[0]), "utf8")).requestId, "job-b-1");
  assert.deepEqual(readLedger(await pair.lines()).creates, ["seeder job-seeder-1", "a job-a-1", "b job-b-1"]);
  if (exhaust) {
    await pair.open("vanish", "job-b-1");
    const result = await b;
    assert.notEqual(result.code, 0, "a vanished replacement stops the invocation");
    assert.deepEqual(readLedger(await pair.lines()).creates, ["seeder job-seeder-1", "a job-a-1", "b job-b-1"]);
    assert.equal(JSON.parse(await readFile(join(pair.root, "cache", "crawl", files[0]), "utf8")).requestId, "job-b-1");
  } else {
    await pair.open("complete");
    const result = await b;
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(pages(result), ["# job-b-1"]);
    assert.deepEqual(await readdir(join(pair.root, "cache", "crawl")), []);
  }
}

test("an adopted successor can vanish before this invocation creates its first replacement (#390)", (t) => adoptedSuccessorThenVanish(t, false));
test("a vanished replacement after adoption cannot trigger another create (#390)", (t) => adoptedSuccessorThenVanish(t, true));


test("recovery excludes every previously vanished active job (#390)", async (t) => {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll job-seeder-1");
  pair.kill("seeder");
  await pair.open("cycle", JSON.stringify(["job-seeder-1", "job-ghost"]));
  const actor = pair.start("actor");
  await pair.see(/^actor (poll job-actor-1|cycle-limit)/);
  const ledgerBefore = readLedger(await pair.lines());
  assert.deepEqual(ledgerBefore.creates, ["seeder job-seeder-1", "actor job-actor-1"], (await pair.lines()).join("\n"));
  assert.deepEqual(ledgerBefore.polled("actor"), ["job-seeder-1", "job-ghost", "job-actor-1"]);
  const raw = await pair.lines();
  assert.equal(raw.filter((line) => line === "actor poll job-seeder-1").length, 1);
  assert.equal(raw.filter((line) => line === "actor poll job-ghost").length, 1);
  const files = (await readdir(join(pair.root, "cache", "crawl"))).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1);
  assert.equal(JSON.parse(await readFile(join(pair.root, "cache", "crawl", files[0]), "utf8")).requestId, "job-actor-1");
  await pair.open("complete");
  const result = await actor;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(pages(result), ["# job-actor-1"]);
  assert.deepEqual(await readdir(join(pair.root, "cache", "crawl")), []);
});


async function preserveDifferentSuccessor(t, successor) {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll job-seeder-1");
  pair.kill("seeder");
  await pair.open("cycle", JSON.stringify(["job-seeder-1", "job-ghost"]));
  await pair.open("hold-cycle-actor", "job-ghost");
  const actor = pair.start("actor");
  await pair.see("actor cycle-held job-ghost");
  const dir = join(pair.root, "cache", "crawl");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1);
  const statePath = join(dir, files[0]);
  const state = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(state.requestId, "job-ghost");
  // Simulate another lock holder publishing a different ID during the poll.
  await writeFile(statePath, JSON.stringify({ ...state, requestId: successor }));
  if (successor !== "job-seeder-1") await pair.open("cycle", JSON.stringify(["job-seeder-1", "job-ghost", successor]));
  await pair.open("release-cycle-actor");
  const result = await actor;
  const lines = await pair.lines();
  assert.notEqual(result.code, 0);
  assert.equal(lines.filter((line) => line === "actor poll job-seeder-1").length, 1, lines.join("\n"));
  if (successor !== "job-seeder-1") assert.equal(lines.filter((line) => line === `actor poll ${successor}`).length, 0, lines.join("\n"));
  assert.deepEqual(readLedger(lines).creates, ["seeder job-seeder-1"]);
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).requestId, successor);
}

test("a different persisted successor already seen missing is retained and never re-polled (#390)", (t) => preserveDifferentSuccessor(t, "job-seeder-1"));
test("an untried different successor is retained when adoption is exhausted (#390)", (t) => preserveDifferentSuccessor(t, "job-new-owner"));

test("recovery limits adoption even when each active job has a new ID (#390)", async (t) => {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll job-seeder-1");
  pair.kill("seeder");
  await pair.open("distinct");
  const actor = pair.start("actor");
  await pair.see(/^actor (poll job-actor-1|cycle-limit)/);
  const lines = await pair.lines();
  const ledger = readLedger(lines);
  assert.deepEqual(ledger.creates, ["seeder job-seeder-1", "actor job-actor-1"], lines.join("\n"));
  assert.deepEqual(ledger.polled("actor"), ["job-seeder-1", "job-distinct-1", "job-actor-1"]);
  await pair.open("complete");
  const result = await actor;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(pages(result), ["# job-actor-1"]);
});


test("a persistence race preserves another owner when adoption is exhausted (#390)", async (t) => {
  const pair = await openPair(t);
  const seeder = pair.start("seeder");
  await pair.see("seeder poll job-seeder-1");
  pair.kill("seeder");
  await pair.open("distinct");
  await pair.open("race-owner");
  const actor = pair.start("actor");
  await pair.see("actor race-owner job-other-owner");
  const result = await actor;
  const lines = await pair.lines();
  assert.notEqual(result.code, 0);
  assert.equal(lines.filter((line) => line === "actor poll job-other-owner").length, 0, lines.join("\n"));
  assert.deepEqual(readLedger(lines).creates, ["seeder job-seeder-1", "actor job-actor-1"]);
  const dir = join(pair.root, "cache", "crawl");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1);
  assert.equal(JSON.parse(await readFile(join(dir, files[0]), "utf8")).requestId, "job-other-owner");
});

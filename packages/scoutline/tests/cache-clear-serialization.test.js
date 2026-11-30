import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const preload = path.join(root, "tests/helpers/cache-clear-preload.mjs");
const cli = path.join(root, "bin/scoutline.js");
function run(env, args, extra = {}, timeoutMs = 12000) {
  const child = spawn(process.execPath, ["--import", preload, cli, ...args], { env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", b => stdout += b); child.stderr.on("data", b => stderr += b);
  let timer, timedOut = false;
  const setDeadline = ms => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, ms);
  };
  const done = new Promise((resolve, reject) => {
    setDeadline(timeoutMs);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr, timedOut }); });
  });
  return { child, done, setDeadline };
}
async function until(fn) {
  for (let i = 0; i < 300; i++) { if (await fn()) return; await delay(20); }
  throw new Error("fixture timed out");
}
test("compiled clear waits for a staged response while writers and prune contend", { timeout: 20000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-clear-"));
  const home = path.join(dir, "home"), tmp = path.join(dir, "tmp"), cache = path.join(dir, "store");
  await fs.mkdir(home); await fs.mkdir(tmp);
  const marker = path.join(dir, "held"), release = path.join(dir, "release");
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, SCOUTLINE_CACHE_DIR: cache, SCOUTLINE_CONFIG_DIR: path.join(dir, "config"), TAVILY_API_KEY: "synthetic-key" };
  const children = [];
  try {
    const first = run(env, ["search", "first synthetic query", "--provider", "tavily", "--no-journal"], { HOLD_PUBLICATION: "1", MARKER: marker, RELEASE: release }); children.push(first);
    await until(async () => fs.access(marker).then(() => true, () => false));
    first.setDeadline(12000);
    const staged = await fs.readFile(marker, "utf8");
    const lock = path.join(cache, "cache/cache-write.lock");
    const inode = (await fs.stat(lock)).ino;
    const markers = ["clear", "writer", "prune"].map(name => path.join(dir, name));
    const clear = run(env, ["cache", "clear"], { CONTENTION_MARKER: markers[0] }); children.push(clear);
    const second = run(env, ["search", "second synthetic query", "--provider", "tavily", "--no-journal"], { CONTENTION_MARKER: markers[1] }); children.push(second);
    const prune = run(env, ["cache", "prune", "--older-than", "1h"], { CONTENTION_MARKER: markers[2] }); children.push(prune);
    await until(async () => (await Promise.all(markers.map(p => fs.access(p).then(() => true, () => false)))).every(Boolean));
    for (const task of [clear, second, prune]) assert.equal(task.child.exitCode, null, "contender must wait for publication");
    assert.equal((await fs.stat(lock)).ino, inode);
    await fs.access(staged);
    await fs.writeFile(release, "go");
    const results = await Promise.all(children.map(c => c.done));
    for (const result of results) assert.equal(result.code, 0, JSON.stringify(result));
    for (const result of [results[0], results[2]]) {
      const parsed = JSON.parse(result.stdout);
      assert.deepEqual(parsed, [{ rank: 1, title: "Synthetic result", url: "https://example.test/synthetic", summary: "Synthetic content" }]);
    }
    const cleared = JSON.parse(results[1].stdout);
    assert.ok([1, 2].includes(cleared.responsesCleared), JSON.stringify(cleared));
    const pruned = JSON.parse(results[3].stdout);
    assert.equal(pruned.prunedResponses, 0);
  } finally {
    await fs.writeFile(release, "go").catch(() => {});
    for (const { child } of children) if (child.exitCode === null) child.kill("SIGKILL");
    await Promise.all(children.map(c => c.done));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("compiled clear reports actual removals for writable, unwritable and empty caches", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-clear-controls-"));
  const cache = path.join(dir, "store"), responses = path.join(cache, "cache");
  const home = path.join(dir, "home"), tmp = path.join(dir, "tmp");
  await fs.mkdir(home); await fs.mkdir(tmp); await fs.mkdir(responses, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, ZAI_CACHE_DIR: cache, SCOUTLINE_CONFIG_DIR: path.join(dir, "config") };
  try {
    const file = path.join(responses, "legacy.json");
    await fs.writeFile(file, "abc");
    // Windows chmod does not enforce POSIX directory write permissions; root bypasses them.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      await fs.chmod(responses, 0o500);
      const denied = await run(env, ["cache", "clear"]).done;
      assert.equal(denied.code, 0); assert.equal(denied.stderr, "");
      assert.deepEqual(JSON.parse(denied.stdout), { responsesCleared: 0, toolsCleared: 0, bytesFreed: 0, responseStagesPurged: 0, responseStagesSkipped: null });
      assert.equal(await fs.readFile(file, "utf8"), "abc");
      await fs.chmod(responses, 0o700);
    }
    let result = await run(env, ["cache", "clear"]).done;
    assert.equal(result.code, 0); assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), { responsesCleared: 1, toolsCleared: 0, bytesFreed: 3, responseStagesPurged: 0, responseStagesSkipped: 0 });
    result = await run(env, ["cache", "clear"]).done;
    assert.equal(result.code, 0); assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), { responsesCleared: 0, toolsCleared: 0, bytesFreed: 0, responseStagesPurged: 0, responseStagesSkipped: 0 });
  } finally {
    await fs.chmod(responses, 0o700).catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("stalled CLI children are killed and reaped at the deadline", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-clear-timeout-"));
  const home = path.join(dir, "home"), tmp = path.join(dir, "tmp");
  await fs.mkdir(home); await fs.mkdir(tmp);
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, SCOUTLINE_CACHE_DIR: path.join(dir, "store"), SCOUTLINE_CONFIG_DIR: path.join(dir, "config"), TAVILY_API_KEY: "synthetic-key" };
  let task;
  try {
    const marker = path.join(dir, "held");
    task = run(env, ["search", "stalled synthetic query", "--provider", "tavily", "--no-journal"], { HOLD_PUBLICATION: "1", MARKER: marker, RELEASE: path.join(dir, "never") });
    await until(async () => fs.access(marker).then(() => true, () => false));
    task.setDeadline(2000);
    const result = await task.done;
    assert.equal(result.timedOut, true);
    assert.equal(result.signal, "SIGKILL");
  } finally {
    if (task) await task.done;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/** Provenance for response-cache stages. Unknown identity always means retain. */
import crypto from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { assertTestSafeWrite, isTestIsolationViolation } from "./test-isolation.js";

interface Identity { boot: string; namespace: string; start: string }

async function processStart(pid: string): Promise<string> {
  const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8");
  const end = stat.lastIndexOf(")");
  if (end < 0) throw new Error("Invalid process stat");
  const start = stat.slice(end + 2).trim().split(/\s+/)[19];
  if (!start || !/^\d+$/.test(start)) throw new Error("Invalid process start");
  return start;
}

async function localIdentity(): Promise<Identity | undefined> {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return undefined;
  try {
    // A procfs mounted for a different PID namespace cannot identify process.pid.
    if (await fs.readlink("/proc/self") !== String(process.pid)) return undefined;
    const boot = (await fs.readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim().replaceAll("-", "");
    const ns = await fs.readlink("/proc/self/ns/pid");
    const namespace = /^pid:\[(\d+)\]$/.exec(ns)?.[1];
    const start = await processStart("self");
    if (!/^[a-f0-9]{32}$/.test(boot) || !namespace) return undefined;
    return {boot, namespace, start};
  } catch { return undefined; }
}

export async function responseStageId(): Promise<(() => string) | undefined> {
  const owner = await localIdentity();
  if (!owner) return undefined;
  return () => `sc1-${owner.boot}-${owner.namespace}-${owner.start}-${crypto.randomUUID()}`;
}

async function trustedDirectory(dir: string): Promise<boolean> {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return false;
  try {
    const absolute = path.resolve(dir);
    // Both root and response directory must be direct, private, user-owned directories.
    if (await fs.realpath(absolute) !== absolute) return false;
    for (const p of [path.dirname(absolute), absolute]) {
      const s = await fs.lstat(p);
      if (!s.isDirectory() || s.uid !== process.getuid() || (s.mode & 0o022) !== 0) return false;
    }
    return true;
  } catch { return false; }
}

/** Returns size only if a positively identified dead writer's stage was unlinked. */
export async function purgeAbandonedResponseStage(dir: string, name: string): Promise<number | undefined> {
  const match = /^\..+\.(\d+)\.sc1-([a-f0-9]{32})-(\d+)-(\d+)-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.tmp$/.exec(name);
  if (!match || !(await trustedDirectory(dir))) return undefined;
  const [, pid, boot, namespace, start] = match;
  if (!pid || !boot || !namespace || !start) return undefined;
  const local = await localIdentity();
  if (!local || local.boot !== boot || local.namespace !== namespace) return undefined;
  const numericPid = Number(pid);
  if (!Number.isSafeInteger(numericPid) || numericPid <= 0) return undefined;
  let dead = false;
  try {
    process.kill(numericPid, 0);
    // An accessible, different start proves PID reuse; unreadable proc is unknown.
    try { dead = (await processStart(pid)) !== start; } catch { return undefined; }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") return undefined;
    dead = true;
  }
  if (!dead) return undefined;
  const file = path.join(dir, name);
  try {
    const first = await fs.lstat(file, { bigint: true });
    if (!first.isFile() || first.uid !== BigInt(process.getuid!())) return undefined;
    if (!(await trustedDirectory(dir))) return undefined;
    const last = await fs.lstat(file, { bigint: true });
    if (!last.isFile() || last.uid !== BigInt(process.getuid!()) || first.dev !== last.dev || first.ino !== last.ino) return undefined;
    // Node lacks unlink-by-inode. This final lookup assumes cooperative cache storage.
    if (last.size > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    assertTestSafeWrite(file, "purgeAbandonedResponseStage");
    await fs.unlink(file);
    return Number(last.size);
  } catch (error) {
    if (isTestIsolationViolation(error)) throw error;
    return undefined;
  }
}

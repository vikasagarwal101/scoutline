/** Provenance for response-cache stages. Unknown identity always means retain. */
import crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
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

async function trustedDirectory(dir: string): Promise<{dev: bigint; ino: bigint} | undefined> {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return undefined;
  try {
    const absolute = path.resolve(dir);
    if (await fs.realpath(absolute) !== absolute) return undefined;
    const root = await fs.lstat(path.dirname(absolute), { bigint: true });
    const response = await fs.lstat(absolute, { bigint: true });
    const uid = BigInt(process.getuid());
    if (!root.isDirectory() || root.uid !== uid || (root.mode & 0o022n) !== 0n ||
        !response.isDirectory() || response.uid !== uid || (response.mode & 0o022n) !== 0n) return undefined;
    return { dev: response.dev, ino: response.ino };
  } catch { return undefined; }
}

/** Returns size only if a positively identified dead writer's stage was unlinked. */
export async function purgeAbandonedResponseStage(dir: string, name: string): Promise<number | undefined> {
  const match = /^\..+\.(\d+)\.sc1-([a-f0-9]{32})-(\d+)-(\d+)-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.tmp$/.exec(name);
  if (!match || path.basename(name) !== name) return undefined;
  const checkedDirectory = await trustedDirectory(dir);
  if (!checkedDirectory) return undefined;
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
  let directory: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    directory = await fs.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const opened = await directory.stat({ bigint: true });
    const uid = BigInt(process.getuid!());
    if (!opened.isDirectory() || opened.uid !== uid || (opened.mode & 0o022n) !== 0n ||
        opened.dev !== checkedDirectory.dev || opened.ino !== checkedDirectory.ino) return undefined;
    // procfs magic-link traversal pins the verified directory descriptor, not its ancestors.
    const file = path.join(`/proc/self/fd/${directory.fd}`, name);
    const first = await fs.lstat(file, { bigint: true });
    if (!first.isFile() || first.uid !== uid) return undefined;
    const currentDirectory = await directory.stat({ bigint: true });
    if (!currentDirectory.isDirectory() || currentDirectory.uid !== uid ||
        (currentDirectory.mode & 0o022n) !== 0n || currentDirectory.dev !== opened.dev ||
        currentDirectory.ino !== opened.ino) return undefined;
    const last = await fs.lstat(file, { bigint: true });
    if (!last.isFile() || last.uid !== uid || first.dev !== last.dev || first.ino !== last.ino) return undefined;
    // Node lacks unlink-by-inode. The final name lookup assumes cooperative same-directory storage.
    if (last.size > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    assertTestSafeWrite(file, "purgeAbandonedResponseStage");
    await fs.unlink(file);
    return Number(last.size);
  } catch (error) {
    if (isTestIsolationViolation(error)) throw error;
    return undefined;
  } finally {
    await directory?.close().catch(() => {});
  }
}

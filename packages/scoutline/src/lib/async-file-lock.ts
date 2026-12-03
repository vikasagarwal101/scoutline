/**
 * Shared async file-mutex for serializing create-persist critical sections.
 *
 * Extracted from the near-identical `withCrawlLock` (firecrawl) and
 * `withResearchLock` (parallel) into a single reusable helper. Any
 * long-running capability that POSTs to create a server-side job then
 * persists the job ID should wrap the create-persist sequence in this lock
 * so concurrent identical invocations serialize — the second caller waits,
 * then re-reads the state file and finds the first's persisted job ID
 * instead of creating (and billing) a second job.
 *
 * The lock is a directory published with a unique owner marker already
 * inside it. The marker's mtime is the lease. A holder refreshes and
 * removes only its own marker, even if it resumes after stale takeover.
 *
 * When `stateDir` is undefined (in-memory test mode), the lock is a no-op —
 * tests are single-process and need no cross-process serialization.
 */

import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { assertTestSafeWrite } from "./test-isolation.js";

/**
 * Default lock timing constants. Consumers that need the standard values
 * (30s acquire timeout, 10-min stale threshold) should import these
 * instead of duplicating magic numbers.
 */
export const DEFAULT_LOCK_TIMEOUT_MS = 30000;
export const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000;

/** The lock paths permanently reserved by the SQLite tick lock. */
export const TICK_LOCK_DIR_PREFIX = "fact-monitor-";

/**
 * Options for {@link withAsyncFileLock}.
 */
export interface AsyncFileLockOptions {
  /** Fail on the first contention without waiting or breaking a stale lock. */
  readonly noWait?: boolean;
  /** With noWait, inspect and reap at most one stale lock, then retry once. */
  readonly reapStaleOnNoWait?: boolean;
  /** How long to wait for a contended lock before giving up (ms). */
  readonly timeoutMs: number;
  /** A lock older than this is treated as stale and broken (ms). */
  readonly staleMs: number;
  /**
   * Injectable timer (tests pass a capped timer so lock-acquire retry
   * loops resolve faster than the production 500ms sleep).
   */
  readonly setTimeout?: typeof setTimeout;
  /** Label used in the timeout error message (e.g. "Firecrawl crawl"). */
  readonly timeoutLabel: string;
  /**
   * Cooperative-cancellation signal (issue #47). When aborted — before
   * the call or during the lock wait — the pending wait rejects promptly
   * with a {@link LockTimeoutError} instead of sleeping through to the
   * acquire deadline. A live critical section is NOT interrupted: the
   * holder's `fn` owns its own signal handling.
   */
  readonly signal?: AbortSignal;
}

/**
 * Lock-acquire failure: the acquire deadline passed, or the caller's
 * signal aborted the wait (issue #47). Deliberately NOT a `TimeoutError`
 * and deliberately free of the substrings "timeout"/"timed out"/
 * "etimedout": provider error normalizers (`normalizeFirecrawlError`,
 * `normalizeTavilyError`, ...) classify unknown errors whose message
 * contains "timed out" as request `TimeoutError`s and attach
 * request-timeout guidance (`Z_AI_TIMEOUT` & co.) that cannot influence
 * this fixed lock deadline (issue #48). Consumers that need a
 * provider-specific envelope detect this class via `instanceof`.
 */
export class LockTimeoutError extends Error {
  /** The lock's `timeoutLabel` ("Firecrawl crawl", "Cache prune", ...). */
  readonly label: string;
  constructor(label: string, detail: string) {
    super(`${label} ${detail}`);
    this.name = "LockTimeoutError";
    this.label = label;
  }
}

/**
 * Check if an error is an EEXIST (file already exists) error from `fs.open`
 * with the `wx` flag.
 */
function isEexistError(err: unknown): boolean {
  return err instanceof Error && "code" in err && (err as { code: unknown }).code === "EEXIST";
}

/**
 * Check if an error is an ENOENT (no such file or directory) error. The
 * only `fs.stat` failure that means "no lock / fresh start" — every other
 * stat error is a real I/O failure and must propagate (issue #46).
 */
function isEnoentError(err: unknown): boolean {
  return err instanceof Error && "code" in err && (err as { code: unknown }).code === "ENOENT";
}

/**
 * Legacy file recovery. The re-stat narrows the race with another
 * legacy acquisition. Unlink can never remove a current directory lock.
 *
 * `mtimeMs` is part of the identity triple because some filesystems
 * (notably overlayfs on CI runners) REUSE inode numbers aggressively: an
 * unlinked lock immediately recreated by a successor can receive the
 * same ino+dev, defeating the inode guard alone (observed on GitHub
 * Actions 2026-09-10: the successor's lock was unlinked and the test
 * read ENOENT). A successor is always written at or after the stale
 * lock's mtime, so an mtime newer than the statted one means "not ours".
 *
 * Exported for tests (they must be able to pin the not-ours-don't-touch
 * branch without staging a real multi-process race).
 */
export async function breakStaleLock(
  lockPath: string,
  statted: { readonly ino: number; readonly dev: number; readonly mtimeMs: number },
  propagateUnlinkError = false,
): Promise<void> {
  let current: Awaited<ReturnType<typeof fs.stat>>;
  try {
    current = await fs.stat(lockPath);
  } catch (error) {
    if (isEnoentError(error)) return; // already gone — nothing to break
    throw error;
  }
  if (current.ino !== statted.ino || current.dev !== statted.dev) return;
  if (current.mtimeMs > statted.mtimeMs) return; // same inode number, newer write — a reused inode holding a successor's lock
  await fs.unlink(lockPath).catch((error: unknown) => {
    if (propagateUnlinkError && !isEnoentError(error)) throw error;
  });
}

const ownerMarkerPattern = /^owner-[a-f0-9-]{36}$/;

async function lockExists(lockPath: string): Promise<boolean> {
  try {
    await fs.lstat(lockPath);
    return true;
  } catch (error) {
    if (isEnoentError(error)) return false;
    throw error;
  }
}

async function publishLock(lockPath: string, owner: string): Promise<boolean> {
  const stage = path.join(path.dirname(lockPath), `.scoutline-${owner}.lock`);
  await fs.mkdir(stage, { mode: 0o700 });
  const marker = path.join(stage, owner);
  let published = false;
  try {
    // An inherited umask can mask owner traversal even for a private stage.
    await fs.chmod(stage, 0o700);
    await fs.writeFile(marker, "", { flag: "wx", mode: 0o600 });
    for (let retriedVanished = false; ; retriedVanished = true) {
      try {
        // A live successor is nonempty from the instant of publication, so
        // neither rename nor a delayed rmdir can displace it.
        await fs.rename(stage, lockPath);
        published = true;
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (isEexistError(error) || code === "ENOTEMPTY" || code === "ENOTDIR") return false;
        // On Windows, EPERM can mean a destination existed at rename time.
        // If it disappeared before inspection, retry once. A persistent
        // permission failure without a destination still propagates.
        if (process.platform !== "win32" || code !== "EPERM") throw error;
        if (await lockExists(lockPath)) return false;
        if (retriedVanished) throw error;
      }
    }
  } finally {
    if (!published) {
      await fs.unlink(marker).catch(() => {});
      await fs.rmdir(stage).catch(() => {});
    }
  }
}

async function removeOwner(lockPath: string, owner: string, strict = false): Promise<void> {
  await fs.unlink(path.join(lockPath, owner)).catch((error: unknown) => {
    if (strict && !isEnoentError(error)) throw error;
  });
  // A paused release/breaker can reach this after another owner publishes.
  // Only an empty directory can be removed.
  await fs.rmdir(lockPath).catch((error: NodeJS.ErrnoException) => {
    if (strict && !isEnoentError(error) && error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
  });
}

async function reapContendedLock(lockPath: string, staleMs: number, strict = false): Promise<boolean> {
  try {
    const entry = await fs.lstat(lockPath);
    if (!entry.isDirectory()) {
      // Keep the previous stat error/age behavior for legacy lockfiles,
      // including symlinks, without following a link to an owner marker.
      const legacy = entry.isSymbolicLink() ? await fs.stat(lockPath) : entry;
      if (Date.now() - legacy.mtimeMs <= staleMs) return false;
      await breakStaleLock(lockPath, legacy, strict);
      return true;
    }

    const entries = await fs.readdir(lockPath);
    if (entries.length === 0) {
      // A process can exit after removing its marker but before rmdir.
      await fs.rmdir(lockPath).catch((error: NodeJS.ErrnoException) => {
        if (strict && !isEnoentError(error) && error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
      });
      return true;
    }
    const [owner] = entries;
    if (entries.length !== 1 || owner === undefined || !ownerMarkerPattern.test(owner)) {
      return false;
    }
    const marker = await fs.lstat(path.join(lockPath, owner));
    if (!marker.isFile() || Date.now() - marker.mtimeMs <= staleMs) return false;
    await removeOwner(lockPath, owner, strict);
    return true;
  } catch (error) {
    // Either layout can disappear between the failed publication and its
    // inspection. Back off on a dangling legacy symlink as well.
    if (isEnoentError(error)) return false;
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") {
      const current = await fs.lstat(lockPath).catch((statError) => {
        if (isEnoentError(statError)) return undefined;
        throw statError;
      });
      if (current === undefined || !current.isDirectory()) return false;
    }
    throw error;
  }
}

/**
 * Serialize a critical section via an exclusive lease at
 * `{stateDir}/{identityHash}.lock`.
 *
 * If the lock is held, retries with jittered exponential backoff until acquired or
 * `timeoutMs` elapses. While `fn()` runs, the holder refreshes its marker.
 * Contenders can break the lock when the marker stops being refreshed for
 * longer than `staleMs`. Takeover does not interrupt a displaced callback.
 *
 * When `stateDir` is undefined, the lock is a no-op — `fn()` runs directly.
 *
 * @example
 * ```ts
 * const jobId = await withAsyncFileLock(
 *   stateDir,
 *   identityHash,
 *   async () => createAndPersistJob(),
 *   { timeoutMs: 30_000, staleMs: 600_000, timeoutLabel: "Tavily research" },
 * );
 * ```
 */
export async function withAsyncFileLock<T>(
  stateDir: string | undefined,
  identityHash: string,
  fn: () => Promise<T>,
  options: AsyncFileLockOptions,
): Promise<T> {
  if (stateDir === undefined) return fn();
  assertTestSafeWrite(stateDir, "withAsyncFileLock");
  const lockPath = path.join(stateDir, `${identityHash}.lock`);
  if (path.basename(lockPath).toLowerCase().startsWith(TICK_LOCK_DIR_PREFIX)) {
    throw new LockTimeoutError(options.timeoutLabel, "lock is reserved for the SQLite monitor");
  }

  const setT = options.setTimeout ?? setTimeout;
  const signal = options.signal;
  await fs.mkdir(stateDir, { recursive: true }).catch(() => {});
  const deadline = Date.now() + options.timeoutMs;
  // Target half the stale window, with a 10ms floor and a 5s cap.
  const refreshIntervalMs = Math.min(Math.max(10, Math.floor(options.staleMs / 2)), 5000);
  const lockAborted = (): LockTimeoutError =>
    new LockTimeoutError(options.timeoutLabel, "create-lock wait aborted by signal");
  const lockDeadline = (): LockTimeoutError =>
    new LockTimeoutError(
      options.timeoutLabel,
      `create-lock deadline exceeded after ${options.timeoutMs}ms`,
    );

  // Contention sleep, raced against the caller's signal (issue #47): an
  // abort rejects the pending wait immediately instead of sleeping
  // through to the acquire deadline.
  const sleep = (ms: number): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(lockAborted());
        return;
      }
      if (signal === undefined) {
        setT(() => resolve(), ms);
        return;
      }
      const onAbort = (): void => {
        clearTimeout(id);
        reject(lockAborted());
      };
      const id = setT(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });

  let attempt = 0;
  let triedStaleNoWait = false;
  for (;;) {
    if (signal?.aborted) throw lockAborted();
    if (options.noWait && await lockExists(lockPath)) {
      if (!options.reapStaleOnNoWait || triedStaleNoWait) {
        throw new LockTimeoutError(options.timeoutLabel, "lock is held");
      }
      triedStaleNoWait = true;
      if (await reapContendedLock(lockPath, options.staleMs, true)) continue;
      throw new LockTimeoutError(options.timeoutLabel, "lock is held");
    }
    const owner = `owner-${randomUUID()}`;
    const acquired = await publishLock(lockPath, owner);
    if (signal?.aborted) {
      if (acquired) await removeOwner(lockPath, owner);
      throw lockAborted();
    }
    if (!acquired) {
      if (options.noWait) {
        if (!options.reapStaleOnNoWait || triedStaleNoWait) {
          throw new LockTimeoutError(options.timeoutLabel, "lock is held");
        }
        triedStaleNoWait = true;
        if (await reapContendedLock(lockPath, options.staleMs, true)) continue;
        throw new LockTimeoutError(options.timeoutLabel, "lock is held");
      }
      if (Date.now() > deadline) {
        throw lockDeadline();
      }
      if (await reapContendedLock(lockPath, options.staleMs)) {
        // Preserve one post-reap acquisition attempt. Continued contention
        // still checks the original deadline before another reap or wait.
        await sleep(500);
        continue;
      }
      attempt++;
      const backoffMs = Math.min(
        500,
        Math.floor(50 * Math.pow(1.3, Math.min(attempt, 8)) + Math.random() * 50),
      );
      await sleep(backoffMs);
      // Re-check deadline after sleeping — the sleep may have
      // crossed it, and the next open attempt bypasses the check above.
      if (Date.now() > deadline) {
        throw lockDeadline();
      }
      continue;
    }
    // Lock acquired — run fn() and always clean up. While fn() runs, a
    // self-re-arming timer refreshes only this acquisition's marker.
    const markerPath = path.join(lockPath, owner);
    let refreshAlive = true;
    let refreshTimer: ReturnType<typeof setT> | undefined;
    const refresh = async (): Promise<void> => {
      if (!refreshAlive) return;
      await fs.utimes(markerPath, new Date(), new Date()).catch(() => {});
      if (refreshAlive) refreshTimer = setT(refresh, refreshIntervalMs);
    };
    try {
      refreshTimer = setT(refresh, refreshIntervalMs);
      return await fn();
    } finally {
      refreshAlive = false;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      await removeOwner(lockPath, owner);
    }
  }
}

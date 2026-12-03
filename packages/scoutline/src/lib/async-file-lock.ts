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
 * The lock uses an exclusive `wx`-create lockfile sibling to the state
 * file. A stale lock (holder crashed without releasing) is broken after
 * `staleMs`. While the critical section runs, the lock mtime is refreshed
 * periodically (issue #46/#48a) so a slow-but-live holder is never
 * displaced by the staleMs check.
 *
 * When `stateDir` is undefined (in-memory test mode), the lock is a no-op —
 * tests are single-process and need no cross-process serialization.
 */

import * as fs from "node:fs/promises";
import path from "node:path";
import { assertTestSafeWrite } from "./test-isolation.js";

/**
 * Default lock timing constants. Consumers that need the standard values
 * (30s acquire timeout, 10-min stale threshold) should import these
 * instead of duplicating magic numbers.
 */
export const DEFAULT_LOCK_TIMEOUT_MS = 30000;
export const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000;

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
 * Ownership-safe stale-lock break (review fixup): unlink the lock at
 * `lockPath` ONLY if it still refers to the exact file that was statted
 * as stale — the statted `ino`/`dev`/`mtimeMs` triple. A naked
 * `fs.unlink(lockPath)` can race a second waiter that already broke the
 * same stale lock and re-acquired it: the newcomer's fresh lock would be
 * destroyed and two holders end up inside the critical section. The
 * re-stat narrows the race to the unavoidable unlink-by-name window
 * (Node has no unlink-by-inode); the statted-inode verification is what
 * keeps the common crash-recovery path from destroying a live
 * successor's lock.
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

/**
 * Serialize a critical section via an exclusive lockfile.
 *
 * Creates `{stateDir}/{identityHash}.lock` with `wx` (exclusive create).
 * If the lock is held, retries with jittered exponential backoff until acquired or
 * `timeoutMs` elapses. A lock older than `staleMs` is broken (unlinked) and retried —
 * but only when its mtime is genuinely stale: while `fn()` runs, the
 * holder refreshes the lock mtime (issue #46/#48a), so a live holder is
 * never displaced no matter how long the critical section takes.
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

  const setT = options.setTimeout ?? setTimeout;
  const signal = options.signal;
  await fs.mkdir(stateDir, { recursive: true }).catch(() => {});
  const lockPath = path.join(stateDir, `${identityHash}.lock`);
  const deadline = Date.now() + options.timeoutMs;
  // Mtime-refresh cadence for the critical section (issue #46/#48a): half
  // the stale window, so the worst-case mtime age a contender can observe
  // is strictly below `staleMs`. Floored at 10ms for degenerate tiny
  // staleMs values, capped at 5s so production holds (10-min staleMs)
  // do not touch the file in a tight loop.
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
    let handle;
    try {
      handle = await fs.open(lockPath, "wx");
    } catch (err) {
      // Only EEXIST from the wx-create is a lock-contention signal.
      // Errors from fn() (below) propagate directly without retry.
      if (!isEexistError(err)) throw err;
      if (options.noWait) {
        if (!options.reapStaleOnNoWait || triedStaleNoWait) {
          throw new LockTimeoutError(options.timeoutLabel, "lock is held");
        }
        triedStaleNoWait = true;
      }
      if (!options.noWait && Date.now() > deadline) {
        throw lockDeadline();
      }
      // Break a stale lock (the holder died without releasing). Only
      // ENOENT counts as "no lock / fresh start" — the file vanished
      // between the failed open and this stat (another holder released),
      // so retry the open. Any other stat failure is a real I/O error
      // and propagates verbatim (issue #46) instead of masquerading as
      // contention.
      let stat: Awaited<ReturnType<typeof fs.stat>>;
      try {
        stat = await fs.stat(lockPath);
      } catch (statErr) {
        if (isEnoentError(statErr)) continue;
        throw statErr;
      }
      if (Date.now() - stat.mtimeMs > options.staleMs) {
        // Ownership-safe break: only unlink while the path still holds
        // the exact inode we deemed stale (see breakStaleLock).
        await breakStaleLock(lockPath, stat, options.noWait === true);
        if (options.noWait) continue;
        // Back off after stale-break attempt to avoid a tight loop if
        // the unlink failed or another waiter re-acquired immediately.
        await sleep(500);
        continue;
      }
      if (options.noWait) throw new LockTimeoutError(options.timeoutLabel, "lock is held");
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
    // self-re-arming timer keeps the lock mtime fresh so contenders
    // never observe a live holder as stale (issue #46/#48a).
    let refreshAlive = true;
    let refreshTimer: ReturnType<typeof setT> | undefined;
    const refresh = (): void => {
      if (!refreshAlive) return;
      fs.utimes(lockPath, new Date(), new Date()).catch(() => {});
      refreshTimer = setT(refresh, refreshIntervalMs);
    };
    try {
      refreshTimer = setT(refresh, refreshIntervalMs);
      return await fn();
    } finally {
      refreshAlive = false;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      await handle.close().catch(() => {});
      await fs.unlink(lockPath).catch(() => {});
    }
  }
}

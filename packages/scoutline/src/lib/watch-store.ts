/**
 * Watch store (watch-temporal-diff lane B, ticket T2).
 *
 * Persistence substrate for the `watch` family — no fetch, no diffing,
 * no exit codes here; the tick orchestrator (T5) drives it. Layout
 * under one root (`SCOUTLINE_WATCH_DIR`, else `<config root>/watch`,
 * resolved pure like {@link resolveArtifactsDir}):
 *
 *   <root>/targets.json            — registry (atomic replace under lock)
 *   <root>/<targetId>/snapshots/gen-<n>.snapshot   — bounded ring
 *   <root>/<targetId>/change-log.jsonl             — append-only, never pruned
 *
 * Invariants (binding plan rulings #3/#4/#6):
 *   - ids are minted `newRequestId`-style (`<UTC compact>-<4 hex>`) so
 *     same-second adds still differ, sort chronologically, and are
 *     never reused: uniqueness is enforced against BOTH live ids and
 *     the retired-id tombstones default removal leaves behind.
 *   - the ring advances ONLY through {@link appendSnapshot}: a failed
 *     capture is a change-log `error` entry with `gen: null` and the
 *     snapshot listing is untouched. There is no other gen-advancing
 *     call — this module pins that by construction.
 *   - generation numbers are 1-based and derived from the current MAX
 *     gen (never a file count), so a crash mid-prune that leaves extra
 *     old generations on disk cannot reissue a number.
 *   - the change log is JSONL, appended one `\n`-terminated line per
 *     entry under the per-target lock, and read FAILS CLOSED LOUDLY:
 *     an unknown kind or malformed line throws ValidationError — never
 *     silently skipped (contrast {@link readLog}, which fails open:
 *     curated history tolerates holes; audit evidence must not).
 */
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { createHash, randomBytes as cryptoRandomBytes } from "node:crypto";
import {
  atomicReplaceFile,
  resolveConfigRootPure,
  type ConfigRootEnvironment,
  type ConfigRootPlatform,
} from "./config-store.js";
import { ValidationError } from "./errors.js";
import { assertTestSafeWrite } from "./test-isolation.js";
import {
  DEFAULT_LOCK_STALE_MS,
  DEFAULT_LOCK_TIMEOUT_MS,
  withAsyncFileLock,
} from "./async-file-lock.js";
import { newRequestId, type RandomBytesSource } from "./artifacts.js";

/** Registry filename under the watch root. */
export const WATCH_REGISTRY_FILENAME = "targets.json";
/** Change-log filename under a target dir. */
export const WATCH_CHANGELOG_FILENAME = "change-log.jsonl";
/** Snapshot files live in this per-target subdir as `gen-<n>.snapshot`. */
const WATCH_SNAPSHOTS_DIRNAME = "snapshots";

/** Default ring size (`--keep` overrides per target; plan ruling #6). */
export const WATCH_DEFAULT_KEEP = 5;
/** Smallest legal ring size. */
export const WATCH_MIN_KEEP = 1;
/** Largest legal ring size. */
export const WATCH_MAX_KEEP = 100;

/** v1 target type discriminator (plan ruling #4: page only, additive kinds later). */
export type WatchTargetType = "page";

/** One registry row in `targets.json`. */
export interface WatchTarget {
  readonly id: string;
  readonly name: string;
  readonly type: WatchTargetType;
  readonly url: string;
  readonly keep: number;
  readonly createdAt: string;
}

/** Full registry file shape. */
export interface WatchRegistry {
  readonly targets: readonly WatchTarget[];
  /** Retired ids (default removal leaves the dir): ids are never reused. */
  readonly retiredIds?: readonly string[];
  /** Retired targets whose requested purge has not completed. */
  readonly pendingPurges?: readonly WatchTarget[];
}

/** Environment keys {@link resolveWatchDir} reads. */
export interface WatchDirEnvironment extends ConfigRootEnvironment {
  readonly SCOUTLINE_WATCH_DIR?: string;
}

/**
 * Watch root: `SCOUTLINE_WATCH_DIR` wins; otherwise the config root's
 * `watch/` sibling. Pure — the caller supplies env and platform; the
 * thin `process.env`-reading wrapper is left to the command layer (the
 * {@link newRequestId}/{@link resolveArtifactsDir} pattern) so tests
 * never touch process.env.
 */
export function resolveWatchDir(
  env: WatchDirEnvironment,
  platform: ConfigRootPlatform = { homedir: os.homedir() },
): string {
  return env.SCOUTLINE_WATCH_DIR || path.join(resolveConfigRootPure(env, platform), "watch");
}

/** Injectable knobs for store calls (tests inject small lock timings). */
export interface WatchStoreOptions {
  /** Lock-timing overrides (tests use small values). */
  readonly lock?: {
    readonly timeoutMs?: number;
    readonly staleMs?: number;
    readonly setTimeout?: typeof setTimeout;
  };
}

/** Options for {@link addTarget}. */
export interface AddTargetOptions extends WatchStoreOptions {
  /** The page URL to watch (http(s) only, v1). */
  readonly url: string;
  /** Caller-supplied `--name`; omitted → minted from the URL host+path. */
  readonly name?: string;
  /** Ring size; omitted → {@link WATCH_DEFAULT_KEEP}. */
  readonly keep?: number;
  /** Injection seams — never Date.now()/crypto inside the store. */
  readonly now?: Date | number;
  readonly randomBytes?: RandomBytesSource;
}

/** Options for {@link removeTarget}. */
export interface RemoveTargetOptions extends WatchStoreOptions {
  /** true → also delete the per-target dir (default keeps the evidence). */
  readonly purge?: boolean;
}

/** Stored snapshot metadata (JSON sidecar, `gen-<n>.snapshot`). */
export interface SnapshotMetadata {
  readonly gen: number;
  readonly capturedAt: string;
  readonly byteLength: number;
  readonly contentType?: string;
  readonly finalUrl?: string;
}

/** Options for {@link appendSnapshot}. */
export interface AppendSnapshotOptions extends WatchStoreOptions {
  readonly body: Uint8Array;
  /** Timestamp from the CALLER's injected instant; never Date.now(). */
  readonly now: Date | number;
  /** Final content type after redirects, e.g. `text/html; charset=gbk`. */
  readonly contentType?: string;
  /** Post-redirect URL (plan ruling #7: `finalUrl` recorded). */
  readonly finalUrl?: string;
}

/** {@link readSnapshot} result: raw captured bytes plus their metadata. */
export interface WatchSnapshot extends SnapshotMetadata {
  readonly body: Uint8Array;
}

/** v1 change-log kinds (binding set — future kinds extend this union). */
export type ChangeLogKind = "baseline" | "change" | "moved" | "error" | "no-change";

const CHANGE_LOG_KINDS: readonly ChangeLogKind[] = [
  "baseline",
  "change",
  "moved",
  "error",
  "no-change",
];

/** One appended change-log line. */
export interface ChangeLogEntry {
  readonly at: Date | number | string;
  readonly kind: ChangeLogKind;
  readonly exit: 0 | 1 | 2;
  /** Generation the entry refers to; null for `error` (ring did not advance). */
  readonly gen: number | null;
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
  readonly changed?: readonly string[];
  readonly hashOnly?: boolean;
  readonly finalUrl?: string;
}

/** Parsed change-log line (same shape, `at` normalized to ISO). */
export interface ParsedChangeLogEntry {
  readonly at: string;
  readonly kind: ChangeLogKind;
  readonly exit: number;
  readonly gen: number | null;
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
  readonly changed?: readonly string[];
  readonly hashOnly?: boolean;
  readonly finalUrl?: string;
}

/** Fixed lock identities (the `artifacts-write` precedent). */
const REGISTRY_LOCK = "watch-registry";
const targetLock = (id: string): string => `watch-target-${id}`;

function lockOptions(
  label: string,
  lock: WatchStoreOptions["lock"],
): Parameters<typeof withAsyncFileLock>[3] {
  return {
    timeoutMs: lock?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
    staleMs: lock?.staleMs ?? DEFAULT_LOCK_STALE_MS,
    setTimeout: lock?.setTimeout,
    timeoutLabel: label,
  };
}

function toIso(value: Date | number | string): string {
  return new Date(value).toISOString();
}

/**
 * Format every minted id ever produced by {@link newRequestId} in this
 * codebase: `<UTC compact timestamp>-<4 lowercase hex chars>`. Registry
 * rows are attacker-controllable (a hand-crafted `targets.json` with
 * `id: "../.."` would otherwise escape `<root>` through every
 * `path.join(root, id)` — including `removeTarget --purge`'s recursive
 * `fs.rm`, a directory-deletion primitive outside the watch root).
 * The grammar check rejects separators and other path metacharacters
 * by construction (review).
 */
const TARGET_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{4}$/;

/**
 * Validate one registry row before it is ever used to build a path.
 * Malformed ids, names, urls, keep, or createdAt fail closed loudly —
 * the registry is a trust boundary, not internal state (review).
 */
function validateTargetRow(row: unknown, index: number): WatchTarget {
  if (typeof row !== "object" || row === null) {
    throw new ValidationError(
      `watch targets.json row ${index} is not an object.`,
      "Fix or remove the malformed row in the watch directory.",
    );
  }
  const candidate = row as Partial<WatchTarget>;
  if (
    typeof candidate.id !== "string" ||
    !TARGET_ID_PATTERN.test(candidate.id) ||
    typeof candidate.name !== "string" ||
    candidate.name === "" ||
    (candidate.type !== undefined && candidate.type !== "page") ||
    typeof candidate.url !== "string" ||
    candidate.url === "" ||
    typeof candidate.keep !== "number" ||
    !Number.isInteger(candidate.keep) ||
    candidate.keep < WATCH_MIN_KEEP ||
    candidate.keep > WATCH_MAX_KEEP ||
    typeof candidate.createdAt !== "string" ||
    Number.isNaN(Date.parse(candidate.createdAt))
  ) {
    throw new ValidationError(
      `watch targets.json row ${index} has an invalid or unsafe shape.`,
      "Each row needs a minted id (timestamp-hex), name, url, integer keep, and ISO createdAt. Fix or remove the file in the watch directory.",
    );
  }
  // Scheme gate (review): addTarget enforces http(s), but registry rows
  // are hand-editable — a ftp:/file: URL must fail closed here, before
  // `watch run` ever fetches it.
  requireHttpUrl(candidate.url);
  return {
    id: candidate.id,
    name: candidate.name,
    type: "page",
    url: candidate.url,
    keep: candidate.keep,
    createdAt: candidate.createdAt,
  };
}

/**
 * Validate every registry row AND the retired-id tombstones. Retired
 * ids are also joined into paths by future re-adds, so they carry the
 * same id grammar.
 */
function validateRegistry(candidate: {
  targets: readonly unknown[];
  retiredIds?: readonly unknown[];
  pendingPurges?: readonly unknown[];
}): WatchRegistry {
  const targets = candidate.targets.map((row, index) => validateTargetRow(row, index));
  const retiredIds = candidate.retiredIds?.map((id, index) => {
    if (typeof id !== "string" || !TARGET_ID_PATTERN.test(id)) {
      throw new ValidationError(
        `watch targets.json retiredIds[${index}] is not a minted id.`,
        "Fix or remove the malformed entry in the watch directory.",
      );
    }
    return id;
  });
  const pendingPurges = candidate.pendingPurges?.map((row, index) => validateTargetRow(row, index));
  if (pendingPurges?.some((target, index) =>
    !retiredIds?.includes(target.id) || targets.some((live) => live.id === target.id) ||
    pendingPurges.findIndex((pending) => pending.id === target.id) !== index
  )) {
    throw new ValidationError("watch targets.json has invalid pending purges.");
  }
  const seenIds = new Set<string>();
  for (const target of targets) {
    if (seenIds.has(target.id)) {
      throw new ValidationError(
        `watch targets.json has duplicate live target id "${target.id}".`,
        "Fix or remove the malformed entry in the watch directory.",
      );
    }
    seenIds.add(target.id);
  }
  const seenNames = new Set<string>();
  for (const target of targets) {
    if (seenNames.has(target.name)) {
      throw new ValidationError(
        `watch targets.json has duplicate live target name "${target.name}".`,
        "Fix or remove the malformed entry in the watch directory.",
      );
    }
    seenNames.add(target.name);
  }
  return {
    targets,
    ...(retiredIds !== undefined ? { retiredIds } : {}),
    ...(pendingPurges !== undefined ? { pendingPurges } : {}),
  };
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Registry read: missing file is the empty registry; malformed is loud. */
async function readRegistry(root: string): Promise<WatchRegistry> {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(root, WATCH_REGISTRY_FILENAME), "utf8");
  } catch (error) {
    if (await isEnoent(error)) return { targets: [] };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError(
      "watch targets.json is corrupt (invalid JSON)",
      "Fix or remove the file in the watch directory.",
    );
  }
  const candidate = parsed as { targets?: unknown; retiredIds?: unknown; pendingPurges?: unknown };
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    !Array.isArray(candidate.targets) ||
    (candidate.retiredIds !== undefined && !Array.isArray(candidate.retiredIds)) ||
    (candidate.pendingPurges !== undefined && !Array.isArray(candidate.pendingPurges))
  ) {
    throw new ValidationError(
      "watch targets.json has an unrecognized shape",
      'Expected {"targets":[...]} — fix or remove the file in the watch directory.',
    );
  }
  return validateRegistry(candidate as { targets: readonly unknown[]; retiredIds?: readonly unknown[]; pendingPurges?: readonly unknown[] });
}

async function writeRegistry(root: string, registry: WatchRegistry): Promise<void> {
  await atomicReplaceFile(
    path.join(root, WATCH_REGISTRY_FILENAME),
    `${JSON.stringify(registry, null, 2)}\n`,
  );
}

/** http(s) page URL guard — v1 watch targets are fetchable pages only. */
function requireHttpUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ValidationError(`Invalid watch target URL "${url}".`, "Use a full http(s) URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError(
      `Unsupported watch target URL scheme "${parsed.protocol}"`,
      "Only http(s) page URLs are watchable in v1.",
    );
  }
  return parsed;
}

/** Default name from the URL: host + path slug, `--name` override wins. */
function mintName(parsed: URL): string {
  const slug = parsed.pathname
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => segment.replace(/[^a-zA-Z0-9-]+/g, "-"))
    .join("-");
  return slug === "" ? parsed.host : `${parsed.host}-${slug}`;
}

function requireKeep(keep: number): void {
  if (!Number.isInteger(keep) || keep < WATCH_MIN_KEEP || keep > WATCH_MAX_KEEP) {
    throw new ValidationError(
      `Invalid keep ${keep}: must be an integer between ${WATCH_MIN_KEEP} and ${WATCH_MAX_KEEP}.`,
      "Use --keep <1..100>.",
    );
  }
}

/**
 * Register a watch target. Name defaults to the URL host+path slug;
 * names are unique case-sensitively; ids are minted `newRequestId`-style
 * and checked against both live and retired ids (never reused). The
 * read-check-write runs under the registry lock, so concurrent adds
 * serialize and the loser's duplicate name is caught.
 */
export async function addTarget(
  root: string,
  options: AddTargetOptions,
): Promise<WatchTarget> {
  const parsed = requireHttpUrl(options.url);
  const name = options.name?.trim() || mintName(parsed);
  const keep = options.keep ?? WATCH_DEFAULT_KEEP;
  requireKeep(keep);
  return withAsyncFileLock(
    root,
    REGISTRY_LOCK,
    async () => {
      const registry = await readRegistry(root);
      const nameTaken = registry.targets.some((target) => target.name === name);
      if (nameTaken) {
        throw new ValidationError(
          `Watch target name "${name}" is already in use.`,
          "Use a different --name, or remove the existing target first.",
        );
      }
      // Mint under the lock and retire-check so a removed target's id is
      // never reissued (ids are historical anchors for change logs).
      const now = options.now ?? new Date();
      let id: string;
      do {
        id = newRequestId(now, options.randomBytes);
      } while (
        registry.targets.some((target) => target.id === id) ||
        (registry.retiredIds?.includes(id) ?? false)
      );
      const target: WatchTarget = {
        id,
        name,
        type: "page",
        url: parsed.toString(),
        keep,
        createdAt: toIso(now),
      };
      // Preserve `retiredIds` (review): the tombstones are what keeps
      // removed ids out of the mint loop above; dropping them here would
      // let a future id collision reuse a removed target's historical
      // anchor (its change log lives under the retired id forever).
      await writeRegistry(root, {
        targets: [...registry.targets, target],
        ...(registry.retiredIds !== undefined
          ? { retiredIds: registry.retiredIds }
          : {}),
        ...(registry.pendingPurges !== undefined ? { pendingPurges: registry.pendingPurges } : {}),
      });
      return target;
    },
    lockOptions("Watch registry write", options.lock),
  );
}

/** Registry listing, ascending by id (== chronological, ids sort). */
export async function listTargets(root: string): Promise<readonly WatchTarget[]> {
  const registry = await readRegistry(root);
  return [...registry.targets].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Exact-id lookup with NO name fallback (review: retired-id-as-name
 * collision). `getTarget` may ref-match a name, which is right for
 * user-supplied refs — but the tick/append membership re-checks hold a
 * captured target object and must confirm THAT row still exists; a
 * retired id later reused as a NEW target's name must not satisfy the
 * check for the removed target. Returns null when the id has no live row.
 */
export async function findTargetById(
  root: string,
  id: string,
): Promise<WatchTarget | null> {
  const registry = await readRegistry(root);
  return registry.targets.find((target) => target.id === id) ?? null;
}

/** Resolve one target by exact id, else by exact name. */
export async function getTarget(root: string, ref: string): Promise<WatchTarget> {
  const registry = await readRegistry(root);
  const byId = registry.targets.find((target) => target.id === ref);
  if (byId) return byId;
  const byName = registry.targets.find((target) => target.name === ref);
  if (byName) return byName;
  throw unknownTargetError(ref);
}

function unknownTargetError(ref: string): ValidationError {
  return new ValidationError(
    `Unknown watch target "${ref}".`,
    'Run "scoutline watch list" to see the registered targets.',
  );
}

/**
 * Identity-guarded removal. Default removal deletes ONLY the registry
 * entry — the `<root>/<id>/` change log is evidence and is never pruned
 * implicitly; the id is retired so it is never reused. `purge: true`
 * also deletes the per-target directory.
 *
 * Lock ordering (review: purge raced ticks): the registry lock is held
 * for the whole removal, and the PURGE `fs.rm` additionally runs under
 * the target's own tick lock (`watch-tick-<id>`) and append lock
 * (`watch-target-<id>`), taken at the SAME stateDir the tick and
 * appends use (`<root>/<id>/`) so they guard the same lock files. An
 * in-flight tick's appends either complete before the registry rewrite
 * (purge then removes them) or start after it and are rejected as
 * unknown-target (the registry no longer has the row) — evidence can
 * never be recreated under a purged id. The `fs.rm` unlinks the lock
 * files purge itself holds; that is safe because the lock cleanup
 * tolerates ENOENT and the registry-membership re-check (not the lock)
 * is what bars late writers.
 */
export async function removeTarget(
  root: string,
  ref: string,
  options: RemoveTargetOptions = {},
): Promise<WatchTarget> {
  const lockOpts = lockOptions("Watch registry write", options.lock);
  return withAsyncFileLock(
    root,
    REGISTRY_LOCK,
    async () => {
      const registry = await readRegistry(root);
      const liveById = registry.targets.find((candidate) => candidate.id === ref);
      const pending = options.purge
        ? registry.pendingPurges?.find((candidate) => candidate.id === ref)
        : undefined;
      // A retired ID identifies only its pending purge, never a new target
      // whose name happens to equal that ID, including after cleanup finishes.
      if (options.purge && !liveById && !pending && registry.retiredIds?.includes(ref)) {
        throw unknownTargetError(ref);
      }
      const target = liveById ?? pending ??
        registry.targets.find((candidate) => candidate.name === ref);
      if (!target) throw unknownTargetError(ref);
      if (!pending) {
        await writeRegistry(root, {
          targets: registry.targets.filter((candidate) => candidate.id !== target.id),
          retiredIds: [...(registry.retiredIds ?? []), target.id],
          ...(options.purge || registry.pendingPurges !== undefined
            ? { pendingPurges: [...(registry.pendingPurges ?? []), ...(options.purge ? [target] : [])] }
            : {}),
        });
      }
      if (options.purge) {
        // Serialize with the tick lock (watch-tick-<id>) AND the store's
        // append lock (watch-target-<id>): rm only after every in-flight
        // writer for this target has finished. Lock DIR mirrors the
        // lock's own site (review): withAsyncFileLock writes
        // <stateDir>/<identity>.lock, and runTick (withTargetTickLock)
        // plus the store appends all lock at path.join(root, id) —
        // locking at root would guard DIFFERENT files and serialize
        // against nothing.
        // The rm itself spares *.lock (review): the directory holds the
        // very lock files this critical section runs under — deleting
        // them would let a newcomer wx-create a fresh lock and enter
        // concurrently. Contents go inside the locks; the emptied dir
        // (locks included, already unlinked by then) goes after release —
        // a writer slipping in between still hits the registry-membership
        // re-check and refuses before writing.
        const targetDir = path.join(root, target.id);
        assertTestSafeWrite(targetDir, "watch:purgeTarget");
        const rmContents = () =>
          withAsyncFileLock(targetDir, "watch-target-" + target.id, async () => {
            // lstat, not stat (review): a hand-swapped SYMLINKED target
            // dir would otherwise be followed by the recursive deletes
            // below and purge entries OUTSIDE the watch root. Refuse the
            // swap instead of following it.
            const info = await fs.lstat(targetDir);
            if (info.isSymbolicLink()) {
              throw new ValidationError(
                `watch target directory ${targetDir} is a symlink; refusing to purge through it.`,
                "Remove the symlink and restore the directory, or delete it by hand.",
              );
            }
            const entries = await fs.readdir(targetDir).catch(() => []);
            await Promise.all(
              entries
                .filter((entry) => !entry.endsWith(".lock"))
                .map((entry) =>
                  // rm never follows symlinks for its traversal root, but
                  // keep an explicit lstat guard on directory entries too:
                  // a nested symlinked dir with recursive:true would be
                  // unlinked (fine — it removes the LINK) while its target
                  // survives, so deletion stays inside the watch root.
                  fs.rm(path.join(targetDir, entry), { recursive: true, force: true }),
                ),
            );
          }, lockOpts);
        await withAsyncFileLock(targetDir, "watch-tick-" + target.id, rmContents, lockOpts);
        await fs.rm(targetDir, { recursive: true, force: true });
        const retired = await readRegistry(root);
        await writeRegistry(root, {
          ...retired,
          pendingPurges: (retired.pendingPurges ?? []).filter((candidate) => candidate.id !== target.id),
        });
      }
      return target;
    },
    lockOpts,
  );
}

// ---------------------------------------------------------------------------
// Snapshot ring
// ---------------------------------------------------------------------------

function snapshotDir(root: string, id: string): string {
  return path.join(root, id, WATCH_SNAPSHOTS_DIRNAME);
}

function snapshotPath(root: string, id: string, gen: number): string {
  return path.join(snapshotDir(root, id), `gen-${gen}.snapshot`);
}

/** Parse `gen-<n>.snapshot` filenames; anything else is not a generation. */
function genFromFilename(filename: string): number | undefined {
  const match = /^gen-(\d+)\.snapshot$/.exec(filename);
  return match ? Number(match[1]) : undefined;
}

/**
 * List a target's surviving generations with their metadata, ascending.
 * Reads only `gen-<n>.snapshot` files (the metadata sidecar IS the file —
 * bytes live in a sibling `.bytes` file so metadata stays plain JSON).
 */
export async function listSnapshots(
  root: string,
  id: string,
): Promise<readonly SnapshotMetadata[]> {
  const dir = snapshotDir(root, id);
  let filenames: string[];
  try {
    filenames = await fs.readdir(dir);
  } catch (error) {
    if (await isEnoent(error)) return [];
    throw error;
  }
  const metadata: SnapshotMetadata[] = [];
  for (const filename of filenames) {
    const gen = genFromFilename(filename);
    if (gen === undefined) continue;
    const raw = await fs.readFile(path.join(dir, filename), "utf8");
    metadata.push(JSON.parse(raw) as SnapshotMetadata);
  }
  return metadata.sort((a, b) => a.gen - b.gen);
}

async function requireTarget(root: string, id: string): Promise<WatchTarget> {
  const registry = await readRegistry(root);
  const target = registry.targets.find((candidate) => candidate.id === id);
  if (!target) throw unknownTargetError(id);
  return target;
}

/**
 * Re-check registry membership INSIDE the per-target lock (review:
 * purge raced ticks). `removeTarget` rewrites the registry before
 * purging and takes this same lock for the `fs.rm`, so an append that
 * acquires the lock after a completed purge finds the row gone and
 * refuses — no evidence can be recreated under a purged id.
 */
async function requireTargetUnderLock(root: string, id: string): Promise<WatchTarget> {
  return requireTarget(root, id);
}

/**
 * Append one generation to a target's snapshot ring and return its
 * generation number. The ONLY gen-advancing call in the store. Ordering:
 * mkdir → write gen file → unlink old generations. Atomic-enough first:
 * the new generation is complete on disk before any old generation is
 * unlinked — a crash mid-prune leaves extra old generations, never a
 * hole at the head; the next append re-prunes (keep is recomputed from
 * the full on-disk listing, not from an assumed ring shape).
 */
export async function appendSnapshot(
  root: string,
  id: string,
  options: AppendSnapshotOptions,
): Promise<number> {
  assertTestSafeWrite(path.join(root, id), "watch:appendSnapshot");
  const target = await requireTarget(root, id);
  return withAsyncFileLock(
    path.join(root, id),
    targetLock(id),
    async () => {
      await requireTargetUnderLock(root, id);
      await fs.mkdir(snapshotDir(root, id), { recursive: true, mode: 0o700 });
      // Max gen on disk — NOT a file count: crash leftovers must not
      // reissue a number.
      const listing = await listSnapshots(root, id);
      const maxGen = listing.reduce((max, snap) => Math.max(max, snap.gen), 0);
      const gen = maxGen + 1;
      const bytesPath = path.join(snapshotDir(root, id), `gen-${gen}.snapshot.bytes`);
      await fs.writeFile(bytesPath, options.body, { mode: 0o600 });
      const metadata: SnapshotMetadata = {
        gen,
        capturedAt: toIso(options.now),
        byteLength: options.body.byteLength,
        ...(options.contentType !== undefined ? { contentType: options.contentType } : {}),
        ...(options.finalUrl !== undefined ? { finalUrl: options.finalUrl } : {}),
      };
      // Atomic-enough ordering: metadata sidecar last. A reader that sees
      // a gen file without its bytes file skips it; bytes without a gen
      // file are invisible to the listing and swept by the prune below.
      await atomicReplaceFile(snapshotPath(root, id, gen), `${JSON.stringify(metadata)}\n`);
      // Prune old generations AFTER the new one is durable. keep is
      // recomputed from the listing every time, so stale survivors from
      // a crashed prune are swept here too. Orphaned BYTES files (crash
      // between the two unlinks, or between the bytes write and the
      // metadata write) are invisible to the listing — sweep any
      // `gen-*.snapshot.bytes` with no surviving metadata, or a crashed
      // prune leaks disk forever (review).
      const survivors = [...listing, metadata].sort((a, b) => a.gen - b.gen);
      const excess = survivors.slice(0, Math.max(0, survivors.length - target.keep));
      const survivorGens = new Set(survivors.map((snap) => snap.gen));
      const excessGens = new Set(excess.map((snap) => snap.gen));
      const currentFiles = await fs.readdir(snapshotDir(root, id));
      for (const filename of currentFiles) {
        const orphan = /^gen-(\d+)\.snapshot\.bytes$/.exec(filename);
        if (orphan && !survivorGens.has(Number(orphan[1]))) {
          excessGens.add(Number(orphan[1]));
        }
      }
      const unlinkSwallowingOnlyEnoent = (file: string): Promise<void> =>
        fs.unlink(file).catch((error: unknown) => {
          // ENOENT = a concurrent prune already took it: not an error.
          // Anything else (EACCES, EPERM, EISDIR, ...) is a real failure
          // that would otherwise leave the ring oversized indefinitely
          // (review) — propagate it so the tick reports the error.
          if (isEnoent(error)) return;
          throw error;
        });
      for (const staleGen of excessGens) {
        await unlinkSwallowingOnlyEnoent(path.join(snapshotDir(root, id), `gen-${staleGen}.snapshot`));
        await unlinkSwallowingOnlyEnoent(path.join(snapshotDir(root, id), `gen-${staleGen}.snapshot.bytes`));
      }
      return gen;
    },
    lockOptions("Watch snapshot append", options.lock),
  );
}

/**
 * Read one generation: raw captured bytes plus metadata. A gen whose
 * metadata or bytes are missing (crashed append) is a ValidationError —
 * the ring never advances past a hole, so a listed gen must read.
 */
export async function readSnapshot(root: string, id: string, gen: number): Promise<WatchSnapshot> {
  const dir = snapshotDir(root, id);
  let raw: string;
  try {
    raw = await fs.readFile(path.join(dir, `gen-${gen}.snapshot`), "utf8");
  } catch {
    throw new ValidationError(
      `Watch target ${id} has no snapshot generation ${gen}.`,
      "Run the target's snapshots through listSnapshots for the surviving gens.",
    );
  }
  const metadata = JSON.parse(raw) as SnapshotMetadata;
  let body: Uint8Array;
  try {
    body = new Uint8Array(
      await fs.readFile(path.join(dir, `gen-${gen}.snapshot.bytes`)),
    );
  } catch {
    throw new ValidationError(
      `Snapshot generation ${gen} of ${id} is missing its captured bytes.`,
      "The snapshot is incomplete; treat the generation as absent.",
    );
  }
  return { ...metadata, body };
}

// ---------------------------------------------------------------------------
// Change log
// ---------------------------------------------------------------------------

function validateKind(kind: string): asserts kind is ChangeLogKind {
  if (!(CHANGE_LOG_KINDS as readonly string[]).includes(kind)) {
    throw new ValidationError(
      `Unknown change-log kind "${kind}".`,
      `Use one of: ${CHANGE_LOG_KINDS.join(", ")}.`,
    );
  }
}

/**
 * Structural guard for one parsed log line. Unknown kinds are a
 * ValidationError — the reader fails closed loudly rather than skipping
 * (audit evidence must never thin itself; contrast the artifacts log's
 * fail-open reads).
 */
export function parseChangeLogLine(file: string, line: string, index: number): ParsedChangeLogEntry {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = JSON.parse(line) as Record<string, unknown> | null;
  } catch {
    throw new ValidationError(
      `Change log ${file} line ${index} is malformed JSON.`,
      "The log is append-only evidence; repair it by hand or remove the file to reset.",
    );
  }
  if (parsed === null) {
    throw new ValidationError(
      `Change log ${file} line ${index} is malformed JSON.`,
      "The log is append-only evidence; repair it by hand or remove the file to reset.",
    );
  }
  const kind = parsed.kind;
  if (typeof kind !== "string" || !(CHANGE_LOG_KINDS as readonly string[]).includes(kind)) {
    throw new ValidationError(
      `Change log ${file} line ${index} has unknown kind ${JSON.stringify(kind)}.`,
      "The log is append-only evidence; repair it by hand or remove the file to reset.",
    );
  }
  // Structural validation (review): a bare {"kind":"change"} must fail
  // closed, not surface as at:"undefined"/exit:NaN/gen:NaN — corrupted
  // audit records never reach feed consumers.
  if (typeof parsed.at !== "string") {
    throw new ValidationError(
      `Change log ${file} line ${index} is missing a valid "at" timestamp.`,
      "The log is append-only evidence; repair it by hand or remove the file to reset.",
    );
  }
  if (typeof parsed.exit !== "number") {
    throw new ValidationError(
      `Change log ${file} line ${index} is missing a valid numeric "exit".`,
      "The log is append-only evidence; repair it by hand or remove the file to reset.",
    );
  }
  if (parsed.gen !== null && typeof parsed.gen !== "number") {
    throw new ValidationError(
      `Change log ${file} line ${index} is missing a valid "gen" (number or null).`,
      "The log is append-only evidence; repair it by hand or remove the file to reset.",
    );
  }
  for (const field of ["added", "removed", "changed"] as const) {
    const value = parsed[field];
    if (
      value !== undefined &&
      (!Array.isArray(value) || !value.every((entry) => typeof entry === "string"))
    ) {
      throw new ValidationError(
        `Change log ${file} line ${index} has invalid "${field}" (expected an array of strings).`,
        "The log is append-only evidence; repair it by hand or remove the file to reset.",
      );
    }
  }
  return {
    at: typeof parsed.at === "string" ? parsed.at : String(parsed.at),
    kind: kind as ChangeLogKind,
    exit: typeof parsed.exit === "number" ? parsed.exit : Number(parsed.exit),
    gen: parsed.gen === null ? null : Number(parsed.gen),
    ...(parsed.added !== undefined ? { added: parsed.added as string[] } : {}),
    ...(parsed.removed !== undefined ? { removed: parsed.removed as string[] } : {}),
    ...(parsed.changed !== undefined ? { changed: parsed.changed as string[] } : {}),
    ...(parsed.hashOnly !== undefined ? { hashOnly: Boolean(parsed.hashOnly) } : {}),
    ...(parsed.finalUrl !== undefined ? { finalUrl: parsed.finalUrl as string } : {}),
  };
}

/**
 * Read a target's full change log. Missing/empty file → []. Malformed
 * JSON or unknown kinds throw ValidationError — fail-closed, loudly,
 * never a silent skip.
 */
export async function readChangeLog(
  root: string,
  id: string,
): Promise<readonly ParsedChangeLogEntry[]> {
  const file = path.join(root, id, WATCH_CHANGELOG_FILENAME);
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if (await isEnoent(error)) return [];
    throw error;
  }
  // Fail-closed strictness (review): ONLY the single terminal newline is
  // structural. A blank line anywhere else — including a trailing run of
  // two — is a hand-edited/corrupt log and must throw, not be silently
  // dropped by the `filter` (the fail-closed contract the reader claims).
  if (!raw.endsWith("\n") && raw !== "") {
    throw new ValidationError(
      `${file}: last line is missing its terminating newline (corrupt append).`,
    );
  }
  const body = raw === "" ? "" : raw.slice(0, -1);
  if (body === "") return [];
  return body
    .split("\n")
    .map((line, index) => parseChangeLogLine(file, line, index + 1));
}

/**
 * Append one change-log entry as a single `\n`-terminated JSON line,
 * under the per-target lock so concurrent double-fires serialize (the
 * JSONL analogue of {@link appendLogEntry} — no lost update, no torn
 * line). Validation happens BEFORE the file is opened: an unknown kind
 * never reaches disk.
 */
export async function appendChangeLog(
  root: string,
  id: string,
  entry: ChangeLogEntry,
  options: WatchStoreOptions = {},
): Promise<void> {
  assertTestSafeWrite(path.join(root, id), "watch:appendChangeLog");
  validateKind(entry.kind);
  const line = `${JSON.stringify({
    at: toIso(entry.at),
    kind: entry.kind,
    exit: entry.exit,
    gen: entry.gen,
    ...(entry.added !== undefined ? { added: entry.added } : {}),
    ...(entry.removed !== undefined ? { removed: entry.removed } : {}),
    ...(entry.changed !== undefined ? { changed: entry.changed } : {}),
    ...(entry.hashOnly !== undefined ? { hashOnly: entry.hashOnly } : {}),
    ...(entry.finalUrl !== undefined ? { finalUrl: entry.finalUrl } : {}),
  })}\n`;
  await withAsyncFileLock(
    path.join(root, id),
    targetLock(id),
    async () => {
      await requireTargetUnderLock(root, id);
      await fs.mkdir(path.join(root, id), { recursive: true, mode: 0o700 });
      // 0600, same discipline as atomicReplaceFile and the snapshot
      // bytes: evidence files are owner-only. An existing log with
      // broader permissions is repaired before writing (review): the
      // append-mode open inherits only the creation mode, so a
      // hand-chmodded 0644 log would keep accepting world-readable
      // evidence.
      const logPath = path.join(root, id, WATCH_CHANGELOG_FILENAME);
      const handle = await fs.open(logPath, "a", 0o600);
      try {
        await handle.chmod(0o600).catch(() => {});
        await handle.writeFile(line);
      } finally {
        await handle.close();
      }
    },
    lockOptions("Watch change-log append", options.lock),
  );
}

// Pending captures bridge the JSONL commit and snapshot publication. The tick
// lock is held by the caller; every operation below also holds the target lock.
// The record owns one byte offset on a particular log inode and records the
// preceding tail and exact UTF-8 row. Recovery accepts only an absent row or
// that complete row at the owned offset, syncs it, then exposes metadata and
// prunes. A torn row, changed identity, or conflicting tail fails closed and
// requires repair; neither recovery nor best-effort error logging rewrites it.
// Snapshot bytes and this record are atomically staged before the log write.
const PENDING_CAPTURE = "pending-capture.json";

type PendingCapture = {
  version: 1;
  metadata: SnapshotMetadata;
  line: string;
  offset: number;
  device: number;
  inode: number;
  tail: string;
  digest: string;
  report: unknown;
};

async function pendingCapture(root: string, id: string): Promise<PendingCapture | null> {
  let raw: string;
  try { raw = await fs.readFile(path.join(root, id, PENDING_CAPTURE), "utf8"); }
  catch (error) { if (isEnoent(error)) return null; throw error; }
  const p = JSON.parse(raw) as PendingCapture;
  if (p.version !== 1 || !Number.isSafeInteger(p.metadata?.gen) || p.metadata.gen < 1 ||
      !Number.isSafeInteger(p.offset) || p.offset < 0 || !Number.isSafeInteger(p.device) ||
      !Number.isSafeInteger(p.inode) || typeof p.tail !== "string" || typeof p.line !== "string" ||
      !p.line.endsWith("\n") || p.line.slice(0, -1).includes("\n") ||
      typeof p.metadata.capturedAt !== "string" || !Number.isSafeInteger(p.metadata.byteLength) ||
      p.metadata.byteLength < 0 || typeof p.digest !== "string" || !/^[a-f0-9]{64}$/.test(p.digest) || p.report === undefined) {
    throw new ValidationError("Invalid pending watch capture; repair the watch store before retrying.");
  }
  const entry = parseChangeLogLine("pending watch capture", p.line.slice(0, -1), 1);
  const report = p.report as Record<string, unknown> | null;
  if (entry.gen !== p.metadata.gen || entry.kind === "error" ||
      !report || typeof report !== "object" || report.schemaVersion !== 1 ||
      report.gen !== entry.gen || report.result !== entry.kind ||
      typeof report.target !== "string" || typeof report.nowAt !== "string" ||
      entry.at !== report.nowAt || entry.exit !== (entry.kind === "change" || entry.kind === "moved" ? 1 : 0) ||
      (p.metadata.contentType !== undefined && typeof p.metadata.contentType !== "string") ||
      (p.metadata.finalUrl !== undefined && typeof p.metadata.finalUrl !== "string")) {
    throw new ValidationError("Pending watch capture does not match its log generation.");
  }
  return p;
}

async function logTail(handle: fs.FileHandle, offset: number): Promise<Buffer> {
  const length = Math.min(offset, 64);
  const tail = Buffer.alloc(length);
  if (length) {
    const { bytesRead } = await handle.read(tail, 0, length, offset - length);
    if (bytesRead !== length) throw new ValidationError("Watch log changed during publication.");
  }
  return tail;
}

// Match atomicReplaceFile: Windows does not offer the same directory-sync
// guarantee through this API. On other platforms errors remain fatal.
async function syncWatchTargetDir(root: string, id: string): Promise<void> {
  if (process.platform === "win32") return;
  const directory = await fs.open(path.join(root, id), "r");
  try { await directory.sync(); } finally { await directory.close(); }
}

async function finishPendingCapture(root: string, id: string, target: WatchTarget, pending: PendingCapture): Promise<unknown> {
  if ((pending.report as { target: string }).target !== target.name) {
    throw new ValidationError("Pending watch capture names a different target.");
  }
  const gen = pending.metadata.gen;
  const bytes = await fs.readFile(path.join(snapshotDir(root, id), `gen-${gen}.snapshot.bytes`));
  if (bytes.length !== pending.metadata.byteLength || createHash("sha256").update(bytes).digest("hex") !== pending.digest) {
    throw new ValidationError("Pending watch snapshot bytes are incomplete or corrupt.");
  }
  const metadataPath = snapshotPath(root, id, gen);
  const expectedMetadata = `${JSON.stringify(pending.metadata)}\n`;
  let metadataExists = false;
  try {
    const existing = await fs.readFile(metadataPath, "utf8");
    if (existing !== expectedMetadata) throw new ValidationError("Pending watch snapshot metadata conflicts with the store.");
    metadataExists = true;
  } catch (error) {
    if (!isEnoent(error)) throw error;
  }
  const log = path.join(root, id, WATCH_CHANGELOG_FILENAME);
  const handle = await fs.open(log, "r+");
  try {
    const stat = await handle.stat();
    await handle.chmod(0o600).catch(() => {});
    const row = Buffer.from(pending.line, "utf8");
    const tail = await logTail(handle, pending.offset);
    if (stat.dev !== pending.device || stat.ino !== pending.inode ||
        tail.toString("base64") !== pending.tail ||
        (stat.size !== pending.offset && stat.size !== pending.offset + row.length)) {
      throw new ValidationError("Pending watch capture conflicts with the change log.");
    }
    if (stat.size === pending.offset) {
      const { bytesWritten } = await handle.write(row, 0, row.length, pending.offset);
      if (bytesWritten !== row.length) throw new ValidationError("Watch change-log append was incomplete.");
    } else {
      const actual = Buffer.alloc(row.length);
      const { bytesRead } = await handle.read(actual, 0, actual.length, pending.offset);
      if (bytesRead !== row.length || !actual.equals(row)) {
        throw new ValidationError("Pending watch capture conflicts with the change log.");
      }
    }
    // A successful append or an ambiguous earlier append must reach storage
    // before the snapshot becomes the next baseline.
    await handle.sync();
  } finally { await handle.close(); }
  if (!metadataExists) await atomicReplaceFile(metadataPath, expectedMetadata);
  const listing = await listSnapshots(root, id);
  for (const stale of listing.slice(0, Math.max(0, listing.length - target.keep))) {
    await fs.unlink(snapshotPath(root, id, stale.gen)).catch((error: unknown) => { if (!isEnoent(error)) throw error; });
    await fs.unlink(path.join(snapshotDir(root, id), `gen-${stale.gen}.snapshot.bytes`)).catch((error: unknown) => { if (!isEnoent(error)) throw error; });
  }
  const surviving = new Set(listing.slice(-target.keep).map((snapshot) => snapshot.gen));
  for (const file of await fs.readdir(snapshotDir(root, id))) {
    const match = /^gen-(\d+)\.snapshot\.bytes$/.exec(file);
    if (match && !surviving.has(Number(match[1]))) {
      await fs.unlink(path.join(snapshotDir(root, id), file)).catch((error: unknown) => { if (!isEnoent(error)) throw error; });
    }
  }
  await fs.unlink(path.join(root, id, PENDING_CAPTURE));
  await syncWatchTargetDir(root, id);
  return pending.report;
}

export async function recoverWatchCapture(root: string, id: string): Promise<unknown | null> {
  assertTestSafeWrite(path.join(root, id), "watch:recoverCapture");
  return withAsyncFileLock(path.join(root, id), targetLock(id), async () => {
    const target = await requireTargetUnderLock(root, id);
    // A previous unlink may have succeeded while its directory sync failed.
    // Persist it before treating the absence of pending state as permission
    // for a new fetch or its possible error-log append.
    await syncWatchTargetDir(root, id);
    const pending = await pendingCapture(root, id);
    return pending ? finishPendingCapture(root, id, target, pending) : null;
  }, lockOptions("Watch capture recovery", undefined));
}

export async function publishWatchCapture(
  root: string, id: string, options: AppendSnapshotOptions, entry: ChangeLogEntry, report: unknown,
): Promise<void> {
  assertTestSafeWrite(path.join(root, id), "watch:publishCapture");
  validateKind(entry.kind);
  await withAsyncFileLock(path.join(root, id), targetLock(id), async () => {
    const target = await requireTargetUnderLock(root, id);
    await syncWatchTargetDir(root, id);
    if (await pendingCapture(root, id)) throw new ValidationError("A watch capture is already pending.");
    const listing = await listSnapshots(root, id);
    const gen = (listing.at(-1)?.gen ?? 0) + 1;
    if (entry.gen !== gen) throw new ValidationError("Watch snapshot generation changed during capture.");
    const log = await fs.open(path.join(root, id, WATCH_CHANGELOG_FILENAME), "a+", 0o600);
    let stat: Awaited<ReturnType<typeof log.stat>>;
    let tail: Buffer;
    try {
      stat = await log.stat();
      tail = await logTail(log, stat.size);
      if (stat.size && tail.at(-1) !== 10) throw new ValidationError("Watch change log has a torn final row.");
    } finally { await log.close(); }
    const metadata: SnapshotMetadata = { gen, capturedAt: toIso(options.now), byteLength: options.body.byteLength,
      ...(options.contentType !== undefined ? { contentType: options.contentType } : {}),
      ...(options.finalUrl !== undefined ? { finalUrl: options.finalUrl } : {}) };
    const line = `${JSON.stringify({ ...entry, at: toIso(entry.at) })}\n`;
    await atomicReplaceFile(path.join(snapshotDir(root, id), `gen-${gen}.snapshot.bytes`), options.body);
    const pending: PendingCapture = { version: 1, metadata, line, offset: stat.size, device: stat.dev, inode: stat.ino, tail: tail.toString("base64"), digest: createHash("sha256").update(options.body).digest("hex"), report };
    await atomicReplaceFile(path.join(root, id, PENDING_CAPTURE), `${JSON.stringify(pending)}\n`);
    await finishPendingCapture(root, id, target, pending);
  }, lockOptions("Watch capture publication", options.lock));
}

/** Best effort errors may not append behind an unresolved or torn success. */
export async function appendWatchFailureIfSafe(root: string, id: string, at: Date): Promise<void> {
  assertTestSafeWrite(path.join(root, id), "watch:appendFailure");
  await withAsyncFileLock(path.join(root, id), targetLock(id), async () => {
    await requireTargetUnderLock(root, id);
    // The caller may be reporting a failed sync after a successful unlink.
    // Never append until the directory has passed a fresh durability barrier.
    await syncWatchTargetDir(root, id);
    if (await pendingCapture(root, id)) return;
    const handle = await fs.open(path.join(root, id, WATCH_CHANGELOG_FILENAME), "a+", 0o600);
    try {
      const stat = await handle.stat();
      await handle.chmod(0o600).catch(() => {});
      const tail = await logTail(handle, stat.size);
      if (stat.size && tail.at(-1) !== 10) return;
      await handle.writeFile(`${JSON.stringify({ at: at.toISOString(), kind: "error", exit: 2, gen: null })}\n`);
    } finally { await handle.close(); }
  }, lockOptions("Watch failure append", undefined));
}

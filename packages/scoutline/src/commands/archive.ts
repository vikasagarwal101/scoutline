/**
 * archive command — Internet Archive Wayback Machine integration (ADR-0006).
 *
 * Implements temporal archival intelligence:
 *
 *   - `archive cdx <url-or-pattern> [--from TS] [--to TS] [--status 200] [--limit N]`:
 *     Queries the CDX Server API to enumerate historical captures.
 *   - `archive get <url> [--at <timestamp|best>] [--raw]`:
 *     Replays a capture using Wayback's `id_` verbatim mode (toolbar stripped),
 *     auto-resolving the best snapshot via the Availability API when omitted.
 *   - `archive diff <url> --since <date|duration>`:
 *     One-shot snapshot-vs-live comparison: replays the capture at or
 *     before `--since` (CDX-selected, never nearest-after) and diffs its
 *     sections against the live page (watch-temporal-diff lane B, T3).
 *
 * Credential-free (public, keyless API) dispatched before config load.
 */

import type { CommandResult, TextOutputMode } from "../command-invocation.js";
import { invokeCommand } from "../command-invocation.js";
import type { OutputMode } from "../lib/output.js";
import { ValidationError, TimeoutError, NetworkError } from "../lib/errors.js";
import { rejectSmuggledMaxChars } from "../lib/output-budget.js";
import { normalizeEqualsFormFlags } from "../lib/equals-form.js";
import { MAX_BUFFERED_RESPONSE_BYTES, readBoundedResponseBody } from "../lib/bounded-body.js";
import type { HandlerDependencies } from "../index.js";
import { DEFAULT_USER_AGENT, DEFAULT_FETCH_TIMEOUT_MS } from "./fetch.js";
import {
  extractSections,
  extractSectionsHashOnly,
  diffDocuments,
  isHtmlContentType,
} from "../lib/section-diff.js";

export const ARCHIVE_HELP = `
scoutline archive <subcommand> [args] [options] - Internet Archive Wayback Machine

Subcommands:
  cdx <url-or-pattern>     Query the CDX Server index to enumerate captures
  get <url>                Fetch a capture's raw original content (toolbar stripped)
  diff <url>               Compare a Wayback snapshot against the live page

Each subcommand accepts only its own options. With SCOUTLINE_STRICT_FLAGS
set, an option of another subcommand is rejected instead of ignored.

Options for 'archive cdx':
  --from <timestamp>       Earliest timestamp (e.g. 2020, 20200101)
  --to <timestamp>         Latest timestamp (e.g. 2025, 20251231)
  --status <statuscode>    Filter by HTTP status code (e.g. 200)
  --limit <number>         Max records to return (default: 50, max: 10000)
  --timeout <ms>           Per-request timeout in ms (default: 30000, max: 2147483647)

Options for 'archive get':
  --at <timestamp|best>    Target timestamp or 'best' for nearest (default: best)
  --raw                    Replay decoded text, keeping its trailing-newline state
                           (redaction still applies; an explicit -O wins)
  --timeout <ms>           Per-request timeout in ms (default: 30000, max: 2147483647)
  Reports the capture served after redirects. Unidentified replays fail.

Options for 'archive diff':
  --since <date|duration>  Snapshot boundary: ISO date (2026-08-01), ISO datetime
                           (2026-08-01T12:00:00Z), or duration (30d, 12h, 1w, 2y)
  --timeout <ms>           Per-request timeout in ms (default: 30000, max: 2147483647)
  The replay must identify a capture at or before the boundary.

Global Options:
  --output-format, -O      Output format: data, json, pretty, compact, markdown, refs, tty
`.trim();

export const WAYBACK_CDX_ENDPOINT = "https://web.archive.org/cdx/search/cdx";
export const WAYBACK_AVAILABILITY_ENDPOINT = "https://archive.org/wayback/available";
export const DEFAULT_ARCHIVE_TIMEOUT_MS = 30000;
const MAX_ARCHIVE_METADATA_BYTES = 50 * 1024 * 1024;

// The optional smaller ceiling is an internal test seam, never a public option.
async function readArchiveMetadata(res: Response, testMaxBytes?: number): Promise<unknown> {
  const maxBytes = Number.isSafeInteger(testMaxBytes) && testMaxBytes! > 0
    ? Math.min(testMaxBytes!, MAX_ARCHIVE_METADATA_BYTES)
    : MAX_ARCHIVE_METADATA_BYTES;
  let body: Buffer;
  try {
    body = await readBoundedResponseBody(res.body, maxBytes, "Wayback metadata size");
  } catch (err) {
    if (err instanceof ValidationError && err.message.startsWith("Wayback metadata size (")) {
      throw new ValidationError(`Wayback metadata exceeds the ${maxBytes}-byte in-memory ceiling.`);
    }
    throw err;
  }
  return JSON.parse(new TextDecoder().decode(body)) as unknown;
}

export interface ArchiveCapture {
  readonly timestamp: string;
  readonly statusCode: number;
  readonly length: number;
  readonly digest: string;
  readonly originalUrl: string;
}

export interface ArchiveCdxReport {
  readonly schemaVersion: 1;
  readonly url: string;
  readonly total: number;
  readonly captures: readonly ArchiveCapture[];
}

export interface ArchiveGetReport {
  readonly schemaVersion: 1;
  readonly url: string;
  readonly snapshotTimestamp: string;
  readonly archiveUrl: string;
  readonly statusCode: number;
  readonly bytes: number;
  readonly contentType?: string;
  readonly content?: string;
}

export interface ArchiveDiffOptions {
  readonly since?: string;
  readonly timeout?: number;
}

export interface ArchiveDiffReport {
  readonly schemaVersion: 1;
  readonly url: string;
  readonly asOf: string;
  readonly snapshotTimestamp: string;
  readonly finalUrl: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly hashOnly: boolean;
  readonly moved: boolean;
}

export interface ArchiveCdxOptions {
  readonly from?: string;
  readonly to?: string;
  readonly status?: string;
  readonly limit?: number;
  readonly timeout?: number;
}

export interface ArchiveGetOptions {
  readonly at?: string;
  readonly raw?: boolean;
  readonly timeout?: number;
  /**
   * Presentation routing from the dispatcher: when `--raw` itself selected
   * the text output (no explicit `-O`), the decoded replay keeps the
   * capture's trailing-newline state exactly. An explicit `-O` keeps the
   * ordinary text/envelope presentation, terminator included (#444).
   */
  readonly rawTextReplay?: boolean;
}

/**
 * Fetch with exponential backoff on HTTP 429/503 (rate limiting).
 */
export async function fetchWithArchiveBackoff<T = Response>(
  url: string,
  options: {
    timeout?: number;
    headers?: Record<string, string>;
    sleep?: (ms: number) => Promise<void>;
    /**
     * Abort-timer seam (the flake class: rows exercising non-timeout
     * paths must not arm raceable real timers against local mocks —
     * inject a recording never-fires stub; the default is the real
     * setTimeout). The returned handle flows to clearTimeout verbatim.
     */
    armTimer?: (ms: number, abort: () => void) => ReturnType<typeof setTimeout>;
  } = {},
  consumer?: (res: Response) => Promise<T>,
): Promise<T> {
  const timeoutMs = options.timeout ?? DEFAULT_ARCHIVE_TIMEOUT_MS;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const armTimer = options.armTimer ?? ((ms, abort) => setTimeout(abort, ms));
  const maxRetries = 3;
  let delay = 1000;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = armTimer(timeoutMs, () => controller.abort());

    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "scoutline/1.0 (archive client; investigative research)",
          Accept: "*/*",
          ...options.headers,
        },
        signal: controller.signal,
      });

      if (res.status === 429 || res.status === 503) {
        if (attempt < maxRetries) {
          clearTimeout(timer);
          const jitter = 0.8 + Math.random() * 0.4;
          await sleep(Math.round(delay * jitter));
          delay *= 2;
          continue;
        }
        throw new NetworkError(
          `Archive request rate-limited (HTTP ${res.status}). Please wait before retrying.`,
        );
      }

      if (consumer) {
        return await consumer(res);
      }
      return res as unknown as T;
    } catch (err: unknown) {
      if (err instanceof NetworkError || err instanceof TimeoutError || err instanceof ValidationError) {
        throw err;
      }
      if (controller.signal.aborted) {
        throw new TimeoutError(timeoutMs, `Archive request timed out after ${timeoutMs}ms`);
      }
      if (attempt === maxRetries) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new NetworkError(`Archive request failed: ${msg}`);
      }
      await sleep(delay);
      delay *= 2;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new NetworkError("Archive request failed after retries.");
}

/**
 * Enumerate captures via CDX server.
 */
export async function executeArchiveCdx(
  urlOrPattern: string,
  options: ArchiveCdxOptions = {},
  dependencies: { sleep?: (ms: number) => Promise<void>; cdxEndpoint?: string; metadataMaxBytes?: number } = {},
): Promise<ArchiveCdxReport> {
  if (!urlOrPattern || urlOrPattern.trim().length === 0) {
    throw new ValidationError("URL or pattern is required for archive cdx.");
  }
  rejectSmuggledMaxChars(options, "executeArchiveCdx");

  const queryParams = new URLSearchParams({
    url: urlOrPattern,
    output: "json",
    fl: "timestamp,statuscode,length,digest,original",
  });

  if (options.from) queryParams.set("from", options.from);
  if (options.to) queryParams.set("to", options.to);
  if (options.status) queryParams.set("filter", `statuscode:${options.status}`);
  if (options.limit !== undefined) {
    if (options.limit <= 0 || options.limit > 10000) {
      throw new ValidationError(`--limit must be between 1 and 10000, got ${options.limit}.`);
    }
    queryParams.set("limit", String(options.limit));
  } else {
    queryParams.set("limit", "50");
  }

  const endpoint = dependencies.cdxEndpoint ?? WAYBACK_CDX_ENDPOINT;
  const reqUrl = `${endpoint}?${queryParams.toString()}`;
  const raw = await fetchWithArchiveBackoff(
    reqUrl,
    {
      timeout: options.timeout,
      sleep: dependencies.sleep,
    },
    async (res) => {
      if (!res.ok) {
        // Drain-cancel the body (review): an unread streaming error body
        // pins an Undici connection slot; repeated 5xx can stall later
        // archive requests. cancel() releases the connection.
        await res.body?.cancel().catch(() => {});
        throw new NetworkError(`CDX query failed with HTTP ${res.status}: ${res.statusText}`);
      }
      return readArchiveMetadata(res, dependencies.metadataMaxBytes);
    },
  );
  if (!Array.isArray(raw)) {
    return {
      schemaVersion: 1,
      url: urlOrPattern,
      total: 0,
      captures: [],
    };
  }

  // Row 0 is header columns ["timestamp", "statuscode", "length", "digest", "original"]
  const dataRows = raw.slice(1);
  const captures: ArchiveCapture[] = [];

  for (const row of dataRows) {
    if (Array.isArray(row) && row.length >= 5) {
      captures.push({
        timestamp: String(row[0]),
        statusCode: Number(row[1]) || 0,
        length: Number(row[2]) || 0,
        digest: String(row[3]),
        originalUrl: String(row[4]),
      });
    }
  }

  return {
    schemaVersion: 1,
    url: urlOrPattern,
    total: captures.length,
    captures,
  };
}

/**
 * Resolve snapshot timestamp via Wayback Availability API.
 */
export async function resolveAvailableSnapshot(
  url: string,
  timestampHint?: string,
  dependencies: { sleep?: (ms: number) => Promise<void>; timeout?: number; availabilityEndpoint?: string; metadataMaxBytes?: number } = {},
): Promise<{ timestamp: string; archiveUrl: string }> {
  const queryParams = new URLSearchParams({ url });
  if (timestampHint && timestampHint !== "best") {
    queryParams.set("timestamp", timestampHint);
  }

  const endpoint = dependencies.availabilityEndpoint ?? WAYBACK_AVAILABILITY_ENDPOINT;
  const reqUrl = `${endpoint}?${queryParams.toString()}`;
  const data = await fetchWithArchiveBackoff(
    reqUrl,
    {
      timeout: dependencies.timeout,
      sleep: dependencies.sleep,
    },
    async (res) => {
      if (!res.ok) {
        throw new NetworkError(
          `Wayback availability check failed with HTTP ${res.status}: ${res.statusText}`,
        );
      }
      return (await readArchiveMetadata(res, dependencies.metadataMaxBytes)) as {
        archived_snapshots?: {
          closest?: {
            available?: boolean;
            url?: string;
            timestamp?: string;
            status?: string;
          };
        };
      };
    },
  );


  const closest = data.archived_snapshots?.closest;
  if (!closest || !closest.available || !closest.timestamp) {
    throw new ValidationError(
      `No archived snapshot found for "${url}".`,
      "Use 'scoutline archive cdx <url>' to check if any captures exist.",
    );
  }

  return {
    timestamp: closest.timestamp,
    archiveUrl: closest.url ?? `https://web.archive.org/web/${closest.timestamp}/${url}`,
  };
}

/**
 * Fetch raw capture content via Wayback's `id_` verbatim mode.
 */
export async function executeArchiveGet(
  url: string,
  options: ArchiveGetOptions = {},
  dependencies: {
    sleep?: (ms: number) => Promise<void>;
    availabilityEndpoint?: string;
    replayBaseUrl?: string;
    metadataMaxBytes?: number;
  } = {},
): Promise<ArchiveGetReport> {
  if (!url || url.trim().length === 0) {
    throw new ValidationError("URL is required for archive get.");
  }
  rejectSmuggledMaxChars(options, "executeArchiveGet");

  if (options.at !== undefined && options.at !== "best" && !/^\d{4,14}$/.test(options.at)) {
    throw new ValidationError(
      `Invalid --at timestamp: "${options.at}".`,
      'Allowed values: "best" or a 4 to 14 digit timestamp (YYYYMMDDhhmmss).',
    );
  }

  const requestedTimestamp = options.at && options.at !== "best"
    ? options.at
    : (await resolveAvailableSnapshot(url, options.at, {
      ...dependencies,
      // The availability check honors the caller timeout like the replay request.
      ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    })).timestamp;

  // Notice the `id_` flag right after the timestamp: tells Wayback to return raw original bytes
  const replayBase = dependencies.replayBaseUrl ?? "https://web.archive.org/web";
  const verbatimFetchUrl = `${replayBase}/${requestedTimestamp}id_/${url}`;
  const { snapshotTimestamp, archiveUrl, statusCode, contentType, buffer } = await fetchWithArchiveBackoff(
    verbatimFetchUrl,
    {
      timeout: options.timeout,
      sleep: dependencies.sleep,
    },
    async (res) => {
      const identity = await identifyServedCapture(res, replayBase);
      const contentLength = res.headers.get("content-length");
      if (contentLength && Number(contentLength) > MAX_BUFFERED_RESPONSE_BYTES) {
        throw new ValidationError(
          `Archive capture size (${contentLength} bytes) exceeds in-memory limit (50MB).`,
        );
      }
      const buffer = await readBoundedResponseBody(
        res.body as ReadableStream<Uint8Array> | null,
        MAX_BUFFERED_RESPONSE_BYTES,
        "Archive capture size",
      );
      return {
        ...identity,
        statusCode: res.status,
        contentType: res.headers.get("content-type") || undefined,
        buffer,
      };
    },
  );

  const bytes = buffer.length;

  let content: string | undefined;
  const isExplicitBinary = Boolean(
    contentType &&
      /application\/(pdf|zip|gzip|octet-stream)|image\/|audio\/|video\//i.test(contentType),
  );
  const isTextualMime = Boolean(
    contentType &&
      (contentType.startsWith("text/") ||
        /application\/(json|xml|javascript|atom\+xml|rss\+xml)/i.test(contentType)),
  );

  if (!isExplicitBinary) {
    if (isTextualMime) {
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      } catch {
        content = buffer.toString("utf8");
      }
    } else {
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      } catch {
        // Leave undefined if binary
      }
    }
  }

  return {
    schemaVersion: 1,
    url,
    snapshotTimestamp,
    archiveUrl,
    statusCode,
    bytes,
    ...(contentType ? { contentType } : {}),
    ...(content !== undefined ? { content } : {}),
  };
}

/**
 * Invocation-seam wrapper for archive cdx.
 */
export async function archiveCdxCommand(
  urlOrPattern: string,
  options: ArchiveCdxOptions = {},
): Promise<CommandResult<ArchiveCdxReport>> {
  const data = await executeArchiveCdx(urlOrPattern, options);

  const lines = [
    `Archive CDX Index for ${data.url} (${data.total} captures found):`,
    "Timestamp        Status  Bytes   Digest                            Original URL",
    "--------------------------------------------------------------------------------",
  ];

  for (const c of data.captures.slice(0, 20)) {
    const ts = c.timestamp.padEnd(16);
    const st = String(c.statusCode).padEnd(7);
    const sz = String(c.length).padEnd(7);
    const dg = c.digest.slice(0, 32).padEnd(33);
    lines.push(`${ts} ${st} ${sz} ${dg} ${c.originalUrl}`);
  }
  if (data.total > 20) {
    lines.push(`... and ${data.total - 20} more captures.`);
  }

  const text = lines.join("\n");
  const presentations: Partial<Record<TextOutputMode, string>> = {
    tty: text,
    compact: text,
    markdown: text,
    refs: text,
  };

  return {
    kind: "data",
    data,
    presentations,
  };
}

/**
 * Invocation-seam wrapper for archive get.
 */
export async function archiveGetCommand(
  url: string,
  options: ArchiveGetOptions = {},
): Promise<CommandResult<ArchiveGetReport>> {
  const data = await executeArchiveGet(url, options);

  let presentationText = "";
  if (data.content !== undefined) {
    // Same contract as fetch: the body IS the presentation; `--raw`
    // routes output to a text mode (no JSON envelope) in the
    // dispatcher rather than changing this string.
    presentationText = data.content;
  } else {
    presentationText = `[Archived snapshot: ${data.snapshotTimestamp}, ${data.bytes} bytes, HTTP ${data.statusCode}]`;
  }

  const presentations: Partial<Record<TextOutputMode, string>> = {
    tty: presentationText,
    compact: presentationText,
    markdown: presentationText,
    refs: presentationText,
  };

  return {
    kind: "data",
    data,
    presentations,
    // #444: only the text mode that `--raw` itself selects is the exact
    // replay surface. An explicit `-O` (text or JSON) keeps the ordinary
    // presentation contract, and the binary/status fallback keeps its
    // newline-terminated line.
    ...(options.rawTextReplay === true && data.content !== undefined
      ? { verbatimPresentation: true }
      : {}),
    exitCode: data.statusCode >= 400 ? 1 : 0,
  };
}

/**
 * Duration units accepted by `--since` (e.g. `30d`), mapped to days.
 */
const SINCE_DURATION_UNITS: Record<string, number> = {
  d: 24 * 60 * 60,
  h: 60 * 60,
  w: 7 * 24 * 60 * 60,
  y: 365 * 24 * 60 * 60,
};

/**
 * Resolve `--since` to a target instant T (ms since epoch) and the
 * report's `asOf` echo (ISO date form for plain dates, computed ISO
 * instant for durations). Rejects bare numbers, unknown units, negative
 * durations, and invalid dates — never falls back to a guess.
 */
/**
 * Strict calendar validation for an ISO date or datetime prefix: every
 * field must be in range (`2023-13-45` rolls over in the constructor
 * rather than throwing). The local calendar fields of the parsed date
 * are compared against the input digits — NOT its UTC projection, so
 * a valid `2023-01-01T00:00:00+05:00` (UTC 2022-12-31) is not an
 * overflow (review fix: offset datetimes crossing UTC midnight were
 * wrongly rejected).
 */
function isCalendarOverflow(since: string): boolean {
  // Validate the calendar fields from the INPUT digits alone — no Date
  // projection (review): both host-local getters AND UTC projection are
  // wrong for some input class (local: UTC-negative zones reject valid
  // plain dates; UTC: offset datetimes shift the day). Pure field checks
  // are timezone-independent and offset-correct by construction.
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(since.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return true;
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day < 1 || day > (daysInMonth[month - 1] ?? 30);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function resolveSinceInstant(
  since: string,
  now: () => number = Date.now,
): { atMs: number; asOf: string } {
  const trimmed = since.trim();
  const durationMatch = /^(\d+)([dhwy])$/.exec(trimmed);
  if (durationMatch) {
    const unit = SINCE_DURATION_UNITS[durationMatch[2] ?? ""]!;
    const ms = Number(durationMatch[1]) * unit * 1000;
    // A gigantic digit string overflows Date range and would surface as
    // a RangeError from toISOString — a ValidationError, not UNKNOWN_ERROR.
    if (!Number.isFinite(ms) || Number.isNaN(Date.now() === 0 ? NaN : new Date(now() - ms).getTime())) {
      throw new ValidationError(
        `Invalid --since value: "${since}".`,
        "Duration is out of the representable date range.",
      );
    }
    const atMs = now() - ms;
    return { atMs, asOf: new Date(atMs).toISOString() };
  }
  if (/^\d+([.,]\d+)?$/.test(trimmed)) {
    throw new ValidationError(
      `Invalid --since value: "${since}".`,
      "Durations require a unit: 30d, 12h, 1w, 2y.",
    );
  }
  // ISO GRAMMAR GATE (macroscope follow-up): reject anything that is
  // not a supported ISO date/datetime BEFORE `new Date` — Node parses
  // non-ISO forms like `2023/06/01` in the HOST LOCAL timezone, so
  // identical --since values would select different Wayback cutoffs on
  // different machines. Accepted: date, date+Ttime (Z appended below
  // when offset-less), or explicit Z/±HH:MM/±HHMM offsets.
  const ISO_SINCE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
  if (!ISO_SINCE.test(trimmed)) {
    throw new ValidationError(
      `Invalid --since value: "${since}".`,
      "Use an ISO date (2026-08-01), ISO datetime (2026-08-01T12:00:00Z), or duration (30d).",
    );
  }
  // Datetimes without an explicit offset (`2026-08-01T12:00:00`) parse
  // as LOCAL time per ECMAScript — machine-dependent. Normalize: no
  // offset means Z (review fix), so the same CLI input means the same
  // instant everywhere. Plain dates already parse as UTC.
  const normalized = /^(\d{4}-\d{2}-\d{2})T([0-9:.]+)$/.test(trimmed)
    ? `${trimmed}Z`
    : trimmed;
  const asDate = new Date(normalized);
  // Reject unparseable input AND calendar overflows (isCalendarOverflow
  // validates the calendar fields of the INPUT digits directly — no
  // Date projection; see its docblock).
  if (
    trimmed === "" ||
    Number.isNaN(asDate.getTime()) ||
    isCalendarOverflow(normalized) ||
    Number.isNaN(Date.parse(asDate.toISOString()))
  ) {
    throw new ValidationError(
      `Invalid --since value: "${since}".`,
      "Use an ISO date (2026-08-01), ISO datetime (2026-08-01T12:00:00Z), or duration (30d).",
    );
  }
  const plainDate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  return {
    atMs: asDate.getTime(),
    // Plain dates echo in date form; datetimes echo the ISO instant.
    asOf: plainDate ? trimmed : asDate.toISOString(),
  };
}

/**
 * CDX timestamp (YYYYMMDDhhmmss) of a capture as ms since epoch. CDX
 * accepts truncated timestamps ("2023", "202301"); fill to 14 digits
 * first — month/day default to 01, time fields to 00, exactly CDX's
 * own from/to semantics — so a short form participates in at-or-before
 * selection instead of parsing NaN and being silently excluded.
 */
function cdxTimestampMs(timestamp: string): number {
  const full =
    timestamp.slice(0, 4) +
    (timestamp.slice(4, 6) || "01") +
    (timestamp.slice(6, 8) || "01") +
    (timestamp.slice(8, 10) || "00") +
    (timestamp.slice(10, 12) || "00") +
    (timestamp.slice(12, 14) || "00");
  return Date.parse(
    full.replace(
      /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/,
      "$1-$2-$3T$4:$5:$6Z",
    ),
  );
}
/** Pull the charset parameter out of a Content-Type header, if present. */
export function charsetFromContentType(contentType: string | undefined): string | undefined {
  if (!contentType) return undefined;
  // RFC 9110 allows optional whitespace around the parameter '=' —
  // `charset = iso-8859-1` must yield the label, not undefined (which
  // would silently mis-decode non-UTF-8 bytes as UTF-8).
  const match = /charset\s*=\s*([^;]+)/i.exec(contentType);
  // Strip surrounding quotes — `charset="utf-8"` is legal (RFC 9110)
  // but TextDecoder rejects the quoted label, silently mis-decoding
  // quoted non-UTF-8 content via the UTF-8 fallback.
  return match?.[1]?.trim().replace(/^['"]|['"]$/g, "");
}

/**
 * Select the newest CDX capture whose timestamp is at-or-before T
 * (strict; never nearest-after). No qualifying capture → ValidationError
 * pointing at `archive cdx` — no silent substitution (audit correction 1).
 */
async function selectSnapshotAtOrBefore(
  url: string,
  atMs: number,
  since: string,
  dependencies: {
    sleep?: (ms: number) => Promise<void>;
    cdxEndpoint?: string;
    timeout?: number;
    metadataMaxBytes?: number;
  },
): Promise<string> {
  const to = new Date(atMs).toISOString().replace(/\D/g, "").slice(0, 14);
  // CDX returns captures ASCENDING; a positive limit yields the OLDEST
  // N, which with >N captures before T silently selects a decades-old
  // snapshot. The Wayback CDX server's documented contract supports a
  // NEGATIVE limit ("last N results") — query the newest 100 captures
  // at-or-before T in one round-trip. This query is built here rather
  // than going through executeArchiveCdx because that public option
  // surface (rightly) rejects limit<=0; the CLI --limit gate keeps its
  // 1..10000 contract untouched.
  // NOTE: Internet Archive was unreachable at review time; this rests
  // on the documented negative-limit contract, with the client-side
  // re-filter below retained as defense in depth — if a server ever
  // ignored the negative limit, behavior degrades to the old
  // oldest-50 window, never worse.
  const queryParams = new URLSearchParams({
    url,
    output: "json",
    fl: "timestamp,statuscode,length,digest,original",
    to,
    filter: "statuscode:200",
    limit: "-100",
  });
  const endpoint = dependencies.cdxEndpoint ?? WAYBACK_CDX_ENDPOINT;
  const raw = await fetchWithArchiveBackoff(
    `${endpoint}?${queryParams.toString()}`,
    { sleep: dependencies.sleep, ...(dependencies.timeout !== undefined ? { timeout: dependencies.timeout } : {}) },
    async (res) => {
      if (!res.ok) {
        // Drain-cancel the body (review): an unread streaming error body
        // pins an Undici connection slot; repeated 5xx can stall later
        // archive requests. cancel() releases the connection.
        await res.body?.cancel().catch(() => {});
        throw new NetworkError(`CDX query failed with HTTP ${res.status}: ${res.statusText}`);
      }
      return readArchiveMetadata(res, dependencies.metadataMaxBytes);
    },
  );
  const dataRows = Array.isArray(raw) ? raw.slice(1) : [];
  let best: { timestamp: string; ms: number } | undefined;
  for (const row of dataRows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ms = cdxTimestampMs(String(row[0]));
    if (!Number.isNaN(ms) && ms <= atMs && (!best || ms > best.ms)) {
      best = { timestamp: String(row[0]), ms };
    }
  }
  if (!best) {
    throw new ValidationError(
      `No Wayback capture at or before --since ${since} for "${url}".`,
      "Use 'scoutline archive cdx <url>' to inspect capture coverage.",
    );
  }
  return best.timestamp;
}

/**
 * A replay selector can be partial or redirect. Only a full timestamp on
 * the final verbatim replay route identifies the bytes delivered by Fetch.
 */
async function identifyServedCapture(
  response: Response,
  replayBase: string,
  cutoff?: { atMs: number; since: string },
): Promise<{ snapshotTimestamp: string; archiveUrl: string }> {
  const base = new URL(replayBase);
  const finalUrl = URL.parse(response.url);
  const prefix = `${base.pathname.replace(/\/$/, "")}/`;
  const replayPath = finalUrl?.origin === base.origin && finalUrl.pathname.startsWith(prefix)
    ? finalUrl.pathname.slice(prefix.length)
    : "";
  const [, timestamp = "", target = ""] = /^(\d{14})id_\/(.+)$/.exec(replayPath) ?? [];
  const original = URL.parse(target);
  const ms = cdxTimestampMs(timestamp);
  // Date.parse normalizes some invalid calendar dates. Round-trip to
  // avoid treating a malformed replay timestamp as a valid capture.
  if (!finalUrl || !original || !["http:", "https:"].includes(original.protocol) ||
      !Number.isFinite(ms) ||
      new Date(ms).toISOString().replace(/\D/g, "").slice(0, 14) !== timestamp) {
    await response.body?.cancel().catch(() => {});
    throw new NetworkError("Could not identify the Wayback capture served by the replay.");
  }
  if (cutoff && ms > cutoff.atMs) {
    await response.body?.cancel().catch(() => {});
    throw new ValidationError(
      `Wayback replay served capture ${timestamp} after --since ${cutoff.since}.`,
      "Use 'scoutline archive cdx <url>' to inspect capture coverage.",
    );
  }
  // Keep the final embedded target (including its query), with the
  // public archive URL form used by Get reports.
  return {
    snapshotTimestamp: timestamp,
    archiveUrl: `${base.origin}${prefix}${timestamp}/${target}${finalUrl.search}`,
  };
}

/**
 * Replay a snapshot's RAW original bytes (Wayback `id_` mode) for
 * diff-side consumption. Same bounded-read discipline as archive get.
 */
async function fetchSnapshotRaw(
  url: string,
  requestedTimestamp: string,
  cutoff: { atMs: number; since: string },
  dependencies: {
    sleep?: (ms: number) => Promise<void>;
    replayBaseUrl?: string;
    timeout?: number;
  },
): Promise<{ snapshotTimestamp: string; raw: Buffer; contentType?: string; statusCode: number }> {
  const replayBase = dependencies.replayBaseUrl ?? "https://web.archive.org/web";
  const verbatimFetchUrl = `${replayBase}/${requestedTimestamp}id_/${url}`;
  return fetchWithArchiveBackoff(
    verbatimFetchUrl,
    {
      sleep: dependencies.sleep,
      ...(dependencies.timeout !== undefined ? { timeout: dependencies.timeout } : {}),
    },
    async (res) => {
      // A failed `id_` replay is a FAILED CAPTURE, never content —
      // cross-surface rule (watch run enforces the same on its side).
      if (res.status >= 400) {
        throw new NetworkError(`Snapshot replay failed with HTTP ${res.status}.`);
      }
      const { snapshotTimestamp } = await identifyServedCapture(res, replayBase, cutoff);
      // Declared-length preflight (review): an oversized Content-Length
      // is rejected and cancelled BEFORE the bounded read — a stalled
      // oversized body would otherwise hold the request open for the
      // full timeout. Chunked/absent lengths fall through to the
      // incremental bounded reader.
      const declaredLength = Number(res.headers.get("content-length") ?? "");
      if (Number.isFinite(declaredLength) && declaredLength > MAX_BUFFERED_RESPONSE_BYTES) {
        await res.body?.cancel().catch(() => {});
        throw new ValidationError(
          `Archive capture size (${declaredLength} bytes) exceeds in-memory ceiling (50MB).`,
        );
      }
      const buffer = await readBoundedResponseBody(
        res.body as ReadableStream<Uint8Array> | null,
        MAX_BUFFERED_RESPONSE_BYTES,
        "Archive capture size",
      );
      return {
        snapshotTimestamp,
        raw: buffer,
        contentType: res.headers.get("content-type") || undefined,
        statusCode: res.status,
      };
    },
  );
}

/**
 * Fetch the LIVE side: manual redirect loop (≤10 hops, 303/301/302
 * downgrade semantics per fetch), 50MB bounded read (never
 * `arrayBuffer()`), browser UA, AbortController timeout. Returns the
 * final body plus `moved` — true only when the chain contains a
 * permanent (301/308) hop AND the final URL differs from the request.
 */
export async function fetchLiveDocument(
  url: string,
  timeoutMs: number,
): Promise<{ raw: Buffer; finalUrl: string; moved: boolean; contentType?: string; statusCode: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let sawPermanent = false;
  try {
    let requestUrl = url;
    for (let hop = 0; ; hop++) {
      const res = await fetch(requestUrl, {
        headers: { "User-Agent": DEFAULT_USER_AGENT },
        redirect: "manual",
        signal: controller.signal,
      });
      const location = res.headers.get("location");
      const redirectable = [301, 302, 303, 307, 308].includes(res.status);
      if (!redirectable || !location) {
        // A >=400 live response is a FAILED CAPTURE — reject and cancel
        // BEFORE the bounded read (macroscope follow-up): reading the
        // error body first lets a stalled or oversized error page
        // surface as TimeoutError/ValidationError instead of the
        // failed-capture NetworkError.
        if (res.status >= 400) {
          await res.body?.cancel().catch(() => {});
          throw new NetworkError(`Live fetch failed with HTTP ${res.status}.`);
        }
        // Declared-length preflight (review): same discipline as the
        // archive side — reject an oversized declaration and cancel the
        // body instead of stalling in the reader for the full timeout.
        const declaredLength = Number(res.headers.get("content-length") ?? "");
        if (Number.isFinite(declaredLength) && declaredLength > MAX_BUFFERED_RESPONSE_BYTES) {
          await res.body?.cancel().catch(() => {});
          throw new ValidationError(
            `Live page size (${declaredLength} bytes) exceeds in-memory ceiling (50MB).`,
          );
        }
        const raw = await readBoundedResponseBody(
          res.body as ReadableStream<Uint8Array> | null,
          MAX_BUFFERED_RESPONSE_BYTES,
          "Live page size",
        );
        return {
          raw,
          finalUrl: requestUrl,
          moved: sawPermanent && requestUrl !== url,
          contentType: res.headers.get("content-type") || undefined,
          statusCode: res.status,
        };
      }
      await res.body?.cancel().catch(() => {});
      if (hop >= 10) {
        throw new NetworkError(`Too many redirects (>10) while fetching ${url}`);
      }
      if (res.status === 301 || res.status === 308) sawPermanent = true;
      requestUrl = new URL(location, requestUrl).toString();
    }
  } catch (err: unknown) {
    if (controller.signal.aborted) {
      throw new TimeoutError(timeoutMs, `Live fetch timed out after ${timeoutMs}ms`);
    }
    // Typed errors thrown inside the loop (HTTP >= 400 failed capture,
    // >10 redirects, size ceiling) pass through untouched — no double-wrap.
    if (
      err instanceof NetworkError ||
      err instanceof TimeoutError ||
      err instanceof ValidationError
    ) {
      throw err;
    }
    // No FileError branch (unlike executeFetch): this seam has no @file
    // body (no fs access), so a filesystem-coded cause is never legitimate
    // here. Observable behavior at the second caller (watch tick, via
    // fetchFailureReason watch.ts:331): only error.message is consumed, so
    // typed-wrap vs raw-rethrow is equivalent (same change-log error entry,
    // gen:null, exit 2) and the wrap only improves the reason text.
    const causeMessage =
      err instanceof Error && err.cause instanceof Error
        ? err.cause.message
        : undefined;
    const message = causeMessage ?? (err instanceof Error ? err.message : String(err));
    throw new NetworkError(`Live fetch failed: ${message}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One-shot snapshot-vs-live section diff (watch-temporal-diff lane B, T3).
 *
 * Archive side = snapshot RAW bytes via `id_` replay; live side = real
 * HTTP fetch. Sections extracted from each side's bytes under its own
 * charset hint; non-HTML degrades to hash-only per the engine contract.
 */
export async function executeArchiveDiff(
  url: string,
  options: ArchiveDiffOptions = {},
  dependencies: {
    sleep?: (ms: number) => Promise<void>;
    cdxEndpoint?: string;
    replayBaseUrl?: string;
    now?: () => number;
    metadataMaxBytes?: number;
  } = {},
): Promise<ArchiveDiffReport> {
  if (!url || url.trim().length === 0) {
    throw new ValidationError("URL is required for archive diff.");
  }
  // Guard BEFORE the --since validation so a smuggled maxChars reports
  // as the smuggle, not as a missing --since.
  rejectSmuggledMaxChars(options, "executeArchiveDiff");
  if (typeof options.since !== "string") {
    throw new ValidationError(
      "--since is required for archive diff.",
      "Example: scoutline archive diff https://example.com --since 2026-08-01",
    );
  }

  const { atMs, asOf } = resolveSinceInstant(options.since, dependencies.now);
  const requestedTimestamp = await selectSnapshotAtOrBefore(url, atMs, options.since, {
    sleep: dependencies.sleep,
    cdxEndpoint: dependencies.cdxEndpoint,
    metadataMaxBytes: dependencies.metadataMaxBytes,
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
  });
  const [snapshot, live] = await Promise.all([
    fetchSnapshotRaw(url, requestedTimestamp, { atMs, since: options.since }, {
      sleep: dependencies.sleep,
      replayBaseUrl: dependencies.replayBaseUrl,
      ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    }),
    fetchLiveDocument(url, options.timeout ?? DEFAULT_FETCH_TIMEOUT_MS),
  ]);

  // An HTTP >= 400 live response is a FAILED CAPTURE, never content —
  // a 500 error page is not "everything changed". Cross-surface rule
  // (watch run enforces the same on its ticks). Replay-side status is
  // already checked inside fetchSnapshotRaw.
  if (live.statusCode >= 400) {
    throw new NetworkError(`Live fetch failed with HTTP ${live.statusCode}.`);
  }

  // Content-Type gate (review): a non-HTML media type forces hash-only;
  // unknown/absent types fall back to extractSections' HTML-shaped sniff.
  const extractByMediaType = (
    raw: Uint8Array,
    contentType: string | undefined,
  ) =>
    isHtmlContentType(contentType) === false
      ? extractSectionsHashOnly(raw)
      : extractSections(raw, charsetFromContentType(contentType));
  const diff = diffDocuments(
    extractByMediaType(snapshot.raw, snapshot.contentType),
    extractByMediaType(live.raw, live.contentType),
  );

  return {
    schemaVersion: 1,
    url,
    asOf,
    snapshotTimestamp: snapshot.snapshotTimestamp,
    finalUrl: live.finalUrl,
    added: diff.added,
    removed: diff.removed,
    changed: diff.changed,
    hashOnly: diff.hashOnly,
    // Normalized comparison (see isSameDocumentUrl): a permanent hop to
    // a trailing-slash variant is the same document, not a move.
    moved: live.moved && !isSameDocumentUrl(live.finalUrl, url),
  };
}

/**
 * Same-document URL comparison: normalizes before comparing so a
 * 301 to a trailing-slash variant of the same path is NOT a move,
 * matching watch run's cross-surface rule. Case-insensitive host,
 * trailing-slash-insensitive for non-root paths, query strings stay
 * significant. Unparseable inputs fall back to exact string equality
 * (degrades to the pre-normalization behavior, never worse).
 * Exported for watch.ts to adopt the same comparison.
 */
export function isSameDocumentUrl(a: string, b: string): boolean {
  let ua: URL;
  let ub: URL;
  try {
    ua = new URL(a);
    ub = new URL(b);
  } catch {
    return a === b;
  }
  if (ua.protocol !== ub.protocol || ua.host.toLowerCase() !== ub.host.toLowerCase()) return false;
  const stripTrailingSlash = (pathname: string) =>
    pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (stripTrailingSlash(ua.pathname) !== stripTrailingSlash(ub.pathname)) return false;
  return ua.search === ub.search;
}

/**
 * Invocation-seam wrapper for archive diff.
 */
export async function archiveDiffCommand(
  url: string,
  options: ArchiveDiffOptions = {},
): Promise<CommandResult<ArchiveDiffReport>> {
  const data = await executeArchiveDiff(url, options);

  const parts = [
    `Snapshot ${data.snapshotTimestamp} vs live — as of ${data.asOf}:`,
    `${data.added.length} added, ${data.removed.length} removed, ${data.changed.length} changed` +
      `${data.hashOnly ? " (hash-only)" : ""}`,
  ];
  if (data.moved) {
    parts.push(`Page has permanently moved to ${data.finalUrl}`);
  }
  if (data.added.length > 0) parts.push(`added: ${data.added.join(", ")}`);
  if (data.removed.length > 0) parts.push(`removed: ${data.removed.join(", ")}`);
  if (data.changed.length > 0) parts.push(`changed: ${data.changed.join(", ")}`);
  const text = parts.join("\n");

  const presentations: Partial<Record<TextOutputMode, string>> = {
    tty: text,
    compact: text,
    markdown: text,
    refs: text,
  };

  return {
    kind: "data",
    data,
    presentations,
  };
}

/**
 * Parse CLI args for archive command.
 */
export function parseArchiveArgs(args: readonly string[]): {
  readonly subcommand?: string;
  readonly positional: readonly string[];
  readonly flags: Record<string, string | boolean>;
  readonly showHelp: boolean;
} {
  // #263: `--flag=value` ≡ `--flag value` (central seam). The EXPORTED
  // entry normalizes for direct raw-argv callers (tests); main()'s
  // dispatch path calls parseArchiveTokens with already-normalized
  // tokens — the seam is single-application by construction (a second
  // pass would re-split a produced VALUE that starts with `--` and
  // contains `=`, breaking value preservation: `--foo=--bar=baz`).
  return parseArchiveTokens(normalizeEqualsFormFlags(args));
}

export function parseArchiveTokens(tokens: readonly string[]): {
  readonly subcommand?: string;
  readonly positional: readonly string[];
  readonly flags: Record<string, string | boolean>;
  readonly showHelp: boolean;
} {
  let showHelp = false;
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];

  let i = 0;
  while (i < tokens.length) {
    const arg = tokens[i];
    if (arg === undefined) break;

    if (arg === "--help" || arg === "-h") {
      showHelp = true;
      i++;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = tokens[i + 1];
      if (next && !next.startsWith("-")) {
        flags[key] = next;
        i += 2;
      } else {
        flags[key] = true;
        i++;
      }
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
      i++;
    } else {
      i++;
    }
  }

  const subcommand = positional[0];
  const remainingPositional = positional.slice(1);

  return {
    subcommand,
    positional: remainingPositional,
    flags,
    showHelp,
  };
}

/**
 * Parse and validate the shared `--timeout` flag: positive integer ms,
 * capped at the Node setTimeout ceiling. Throws ValidationError on every
 * failure mode (valueless boolean form, non-digit/zero, over-ceiling);
 * returns undefined when the flag is absent. Shared by cdx, get, and diff
 * so invalid values fail loudly on every subcommand (#172 — cdx/get
 * previously dropped the flag silently). Every occurrence is read (#412):
 * the parser keeps the last, so in `--timeout --timeout 300` the valid
 * repeat hid the occurrence without a value.
 */
function parseArchiveTimeout(
  args: readonly string[],
  raw: string | boolean | undefined,
): number | undefined {
  if (hasValuelessFlag(args, "--timeout")) {
    // Boolean form (`--timeout` with no value) is not silently
    // ignored — matches the watch family's --timeout/--since gates.
    throw new ValidationError(
      "--timeout requires a value.",
      "Must be a positive integer number of milliseconds.",
    );
  }
  if (typeof raw === "string") {
    const ms = Number(raw);
    if (!/^\d+$/.test(raw) || ms === 0) {
      throw new ValidationError(
        `Invalid --timeout: "${raw}".`,
        "Must be a positive integer number of milliseconds.",
      );
    }
    if (ms > 2147483647) {
      // Node setTimeout ceiling (review): larger values clamp to ~1ms.
      throw new ValidationError(
        `Invalid --timeout: "${raw}".`,
        "Must be at most 2147483647 ms (Node setTimeout limit).",
      );
    }
    return ms;
  }
  return undefined;
}

/** Accepted values of `archive get --at`, shared by its two validation errors. */
const AT_HELP = 'Allowed values: "best" or a 4 to 14 digit timestamp (YYYYMMDDhhmmss).';
/** The `archive cdx` flags that take a value, each with the hint of its "requires a value" error. */
const CDX_FILTER_HELP: Readonly<Record<string, string>> = {
  "--from": "Use a Wayback timestamp such as 2020 or 20200101.",
  "--to": "Use a Wayback timestamp such as 2020 or 20200101.",
  "--status": "Use an HTTP status code such as 200.",
  "--limit": "Must be an integer between 1 and 10000.",
};

/**
 * Every value `--flag` takes in `args`, in order; `true` where an occurrence
 * stands without one (#341). Same rule as the parser: the next token is the
 * value only when it exists, is non-empty and does not start with "-", so
 * `--from`, `--from=` and `--from ""` are all valueless. The parser keeps
 * only the last occurrence of a repeated flag, where a later `--from 2020`
 * hid the valueless one, so every occurrence is read here.
 */
function flagValues(args: readonly string[], flag: string): (string | true)[] {
  const values: (string | true)[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== flag) continue;
    const next = args[i + 1];
    values.push(next && !next.startsWith("-") ? next : true);
  }
  return values;
}

/** Whether any occurrence of `--flag` stands without a value. */
function hasValuelessFlag(args: readonly string[], flag: string): boolean {
  return flagValues(args, flag).includes(true);
}

/**
 * Dispatcher handler for `archive` in `src/index.ts`. INPUT CONTRACT:
 * `args` are main()-normalized dispatch tokens (the equals-form seam has
 * run). Raw-argv callers use {@link parseArchiveArgs} — the normalizing
 * boundary; re-normalizing here would re-split produced values that
 * start with `--` (the double-application defect, PR-278 review).
 */
export async function handleArchive(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
  forceRaw = false,
  /**
   * True only when `--raw` selected the output mode itself (no explicit
   * `-O`): the decoded text replay is then written with its own trailing
   * newline state. An explicit `-O` keeps ordinary presentation (#444).
   */
  rawTextReplay = false,
): Promise<number> {
  // Single-application: main() normalized argv before dispatch; raw
  // argv callers use parseArchiveArgs (the normalizing wrapper).
  const { subcommand, positional, flags, showHelp } = parseArchiveTokens(args);

  if (showHelp || subcommand === undefined) {
    deps.invocation.writeStdout(ARCHIVE_HELP);
    return 0;
  }

  if (subcommand === "cdx") {
    const urlOrPattern = positional[0];
    if (!urlOrPattern) {
      throw new ValidationError(
        "URL or pattern is required for archive cdx.",
        "Example: scoutline archive cdx https://example.com/*",
      );
    }

    // #341: a flag the user named never falls back to the default. Every
    // occurrence is checked, because the parser keeps only the last one.
    for (const [flag, hint] of Object.entries(CDX_FILTER_HELP)) {
      if (hasValuelessFlag(args, flag)) {
        throw new ValidationError(`${flag} requires a value.`, hint);
      }
    }
    // #414, #416: a filter value that was supplied must be usable, at every
    // occurrence like the valueless forms above. A blank is no filter.
    // --from/--to carry the CDX server's timestamp, 1 to 14 digits of
    // yyyyMMddhhmmss with the shorter prefixes it documents. --status is
    // whatever regex the CDX server filters statuscode by (`2..` for one),
    // so a nonblank value is forwarded as supplied.
    for (const flag of ["--from", "--to", "--status"]) {
      for (const value of flagValues(args, flag)) {
        if (value === true || value.trim() === "") {
          throw new ValidationError(`${flag} requires a value.`, CDX_FILTER_HELP[flag]);
        }
        if (flag !== "--status" && !/^[0-9]{1,14}$/.test(value)) {
          throw new ValidationError(`Invalid ${flag} timestamp: "${value}".`, CDX_FILTER_HELP[flag]);
        }
      }
    }

    let limit: number | undefined;
    if (typeof flags.limit === "string") {
      if (!/^\d+$/.test(flags.limit)) {
        throw new ValidationError("Invalid --limit: must be a positive integer.");
      }
      const parsedLimit = Number(flags.limit);
      if (parsedLimit <= 0 || parsedLimit > 10000) {
        throw new ValidationError(
          `--limit must be between 1 and 10000, got ${parsedLimit}.`,
        );
      }
      limit = parsedLimit;
    }

    const timeout = parseArchiveTimeout(args, flags.timeout);

    const options: ArchiveCdxOptions = {
      ...(typeof flags.from === "string" ? { from: flags.from } : {}),
      ...(typeof flags.to === "string" ? { to: flags.to } : {}),
      ...(typeof flags.status === "string" ? { status: flags.status } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
    };

    return invokeCommand(
      deps.invocation,
      () => archiveCdxCommand(urlOrPattern, options),
      outputMode,
      deps.now,
      deps.secrets,
    );
  }

  if (subcommand === "get") {
    const url = positional[0];
    if (!url) {
      throw new ValidationError(
        "URL is required for archive get.",
        "Example: scoutline archive get https://example.com --at best",
      );
    }

    if (hasValuelessFlag(args, "--at")) {
      throw new ValidationError("--at requires a value.", AT_HELP);
    }
    if (typeof flags.at === "string" && flags.at !== "best" && !/^\d{4,14}$/.test(flags.at)) {
      throw new ValidationError(
        `Invalid --at timestamp: "${flags.at}".`,
        AT_HELP,
      );
    }

    const timeout = parseArchiveTimeout(args, flags.timeout);

    const options: ArchiveGetOptions = {
      ...(typeof flags.at === "string" ? { at: flags.at } : {}),
      ...(flags.raw === true || forceRaw ? { raw: true } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
      // Dispatcher routing, or a direct caller that left `--raw` in the
      // normalized token stream: both are raw-selected text. An explicit
      // `-O` never survives into normalized tokens, and the seam guard
      // still refuses JSON/data modes, so those keep ordinary output.
      ...(rawTextReplay || flags.raw === true ? { rawTextReplay: true } : {}),
    };

    return invokeCommand(
      deps.invocation,
      () => archiveGetCommand(url, options),
      outputMode,
      deps.now,
      deps.secrets,
    );
  }

  if (subcommand === "diff") {
    const url = positional[0];
    if (!url) {
      throw new ValidationError(
        "URL is required for archive diff.",
        "Example: scoutline archive diff https://example.com --since 30d",
      );
    }
    if (typeof flags.since !== "string") {
      throw new ValidationError(
        "--since is required for archive diff.",
        "Example: scoutline archive diff https://example.com --since 2026-08-01",
      );
    }
    const since = flags.since;
    // #412: the parser keeps the last occurrence, so `--since --since 30d`
    // read as valid. Every occurrence must carry a value.
    if (hasValuelessFlag(args, "--since")) {
      throw new ValidationError(
        "--since requires a value.",
        "Use an ISO date (2026-08-01), ISO datetime (2026-08-01T12:00:00Z), or duration (30d).",
      );
    }

    const timeout = parseArchiveTimeout(args, flags.timeout);

    return invokeCommand(
      deps.invocation,
      () =>
        archiveDiffCommand(url, {
          since,
          ...(timeout !== undefined ? { timeout } : {}),
        }),
      outputMode,
      deps.now,
      deps.secrets,
    );
  }

  throw new ValidationError(
    `Unknown archive subcommand "${subcommand}".`,
    "Valid subcommands: cdx, get, diff.",
  );
}

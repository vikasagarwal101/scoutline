/**
 * Output formatting for Scoutline.
 *
 * This Module exposes the pure, invocation-local output contract from
 * DESIGN.md §3: OUTPUT_MODES, OutputMode, isOutputMode,
 * formatSuccessOutput, and formatErrorOutput. The pure `success` and
 * `error` response builders are retained as utility constructors.
 *
 * P1-10 removed the mutable output surface: there is no module-level output
 * mode, no mode setter/getter, no side-effecting success/error writers, no
 * output-mode environment mutation, and no console writes or process
 * termination here. Command presentation and process writes flow through
 * `invokeCommand` and the Node Adapter.
 */

import type { ScoutlineErrorCode } from "./errors.js";
import { redactCredentialString, configuredSecrets } from "./redact.js";

/**
 * Exhaustive runtime allowlist of every `ScoutlineErrorCode` member.
 * Keeping this paired with the `import type` and compile-time `Exclude`
 * check enforces completeness with zero runtime dependency cycle on
 * `./errors.js`.
 */
const SCOUTLINE_ERROR_CODES = [
  "AUTH_ERROR",
  "TIMEOUT_ERROR",
  "NETWORK_ERROR",
  "VALIDATION_ERROR",
  "QUOTA_ERROR",
  "UNSUPPORTED_CAPABILITY",
  "UNSUPPORTED_OPTION",
  "API_ERROR",
  "FILE_ERROR",
  "UNKNOWN_ERROR",
  "CONFIGURATION_ERROR",
  "CODE_EXECUTION_ERROR",
  "TEST_ISOLATION_VIOLATION",
  "USER_CANCELLED",
  "STORE_CAPACITY",
  "OWNER_BUSY",
  "OWNER_UNCERTAIN",
  "EXPECTED_REVISION",
  "CORRUPT_RECORD",
  "CORRUPT_CONTENT",
  "INVALID_REFERENCE",
  "INVALID_RECORD_INPUT",
  "UNACKNOWLEDGED_INTERRUPTION",
  "DELETION_INCOMPLETE",
] as const satisfies readonly ScoutlineErrorCode[];

const _ALL_ERROR_CODES_COVERED: Exclude<
  ScoutlineErrorCode,
  (typeof SCOUTLINE_ERROR_CODES)[number]
> extends never
  ? true
  : never = true;
void _ALL_ERROR_CODES_COVERED;

const SCOUTLINE_ERROR_CODE_SET: ReadonlySet<string> = new Set(SCOUTLINE_ERROR_CODES);

const FS_ONLY_SYSCALLS: ReadonlySet<string> = new Set([
  "open",
  "stat",
  "lstat",
  "fstat",
  "statfs",
  "access",
  "chmod",
  "fchmod",
  "lchmod",
  "chown",
  "fchown",
  "lchown",
  "unlink",
  "rmdir",
  "rm",
  "rename",
  "copyfile",
  "link",
  "symlink",
  "readlink",
  "realpath",
  "scandir",
  "opendir",
  "readdir",
  "mkdir",
  "mkdtemp",
  "truncate",
  "ftruncate",
  "fsync",
  "fdatasync",
  "utime",
  "futime",
  "lutime",
  "append",
  "watch",
  "cp",
]);

const SHARED_FD_SYSCALLS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "readv",
  "writev",
  "close",
  "sendfile",
]);

const FS_ERROR_CODES: ReadonlySet<string> = new Set([
  "ENOENT",
  "EISDIR",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "EEXIST",
  "EBUSY",
  "EMFILE",
  "ENFILE",
  "ENOSPC",
  "EROFS",
  "EXDEV",
  "ELOOP",
  "ENAMETOOLONG",
  "ENOTEMPTY",
  "EFBIG",
  "EINVAL",
  "EIO",
  "ESPIPE",
  "EBADF",
  "EDQUOT",
  "ETXTBSY",
  "ENXIO",
  "EFAULT",
]);

function isFilesystemSystemError(err: {
  code: unknown;
  errno?: unknown;
  syscall?: unknown;
}): boolean {
  if (
    typeof err.code !== "string" ||
    typeof err.errno !== "number" ||
    typeof err.syscall !== "string"
  ) {
    return false;
  }
  if (!FS_ERROR_CODES.has(err.code)) {
    return false;
  }
  return FS_ONLY_SYSCALLS.has(err.syscall) || SHARED_FD_SYSCALLS.has(err.syscall);
}

export const OUTPUT_MODES = [
  "data",
  "json",
  "pretty",
  "compact",
  "markdown",
  "refs",
  "tty",
] as const;

export type OutputMode = (typeof OUTPUT_MODES)[number];

export interface SuccessResponse<T = unknown> {
  success: true;
  data: T;
  timestamp: number;
}

export interface ErrorResponse {
  success: false;
  error: string;
  code?: string;
  help?: string;
}

export type Response<T = unknown> = SuccessResponse<T> | ErrorResponse;

export function isOutputMode(value: unknown): value is OutputMode {
  return typeof value === "string" && (OUTPUT_MODES as readonly string[]).includes(value);
}

/**
 * Pure success formatter.
 *
 * - `data` mode emits the raw JSON-encoded data (no success envelope).
 * - `json` / `pretty` modes emit the success envelope with the timestamp
 *   taken from the injected `now` (defaults to `Date.now`). `pretty` uses
 *   2-space indentation.
 * - Text-oriented modes (`compact`, `markdown`, `refs`, `tty`) return the
 *   explicitly selected command presentation override when `data` carries
 *   one (i.e. `data.presentations[mode]` is a string). Otherwise they
 *   fall back to the JSON-encoded data.
 *
 * The function performs no I/O and mutates no shared state.
 */
export function formatSuccessOutput<T>(
  data: T,
  mode: OutputMode,
  now: () => number = Date.now,
): string {
  if (mode === "data") {
    return JSON.stringify(data);
  }

  if (mode === "json" || mode === "pretty") {
    const indent = mode === "pretty" ? 2 : 0;
    return JSON.stringify({ success: true, data, timestamp: now() }, null, indent);
  }

  // Text-oriented modes: prefer an explicitly selected command
  // presentation override carried on `data.presentations`.
  if (
    data !== null &&
    typeof data === "object" &&
    "presentations" in data &&
    (data as { presentations?: unknown }).presentations !== null &&
    typeof (data as { presentations?: unknown }).presentations === "object"
  ) {
    const presentations = (data as { presentations: Record<string, unknown> }).presentations;
    const override = presentations[mode];
    if (typeof override === "string") {
      return override;
    }
  }

  return JSON.stringify(data);
}

/**
 * Pure error formatter. Inspects the value through duck typing so this
 * Module has no runtime import from `./errors.js` (type-only import for
 * `ScoutlineErrorCode` avoids any circular runtime dependency).
 *
 * Recognises a ScoutlineError-shaped object (one carrying `message` and a
 * `code` inside the documented `ScoutlineErrorCode` allowlist) and surfaces
 * `help` and `statusCode` when present. Non-allowlisted `code` values are
 * remapped instead of leaked verbatim: Node filesystem `SystemError`s
 * (numeric `errno`, filesystem `syscall`, and a filesystem `code` disjoint
 * from network errnos) map to `FILE_ERROR`, and all other unwrapped errors
 * fall through to `UNKNOWN_ERROR` without forwarding `help` or `statusCode`.
 * Plain `Error` instances and unknown values fall through to `UNKNOWN_ERROR`.
 * `pretty` mode indents; all other modes emit compact JSON.
 *
 * The public envelope contains only the documented fields — `success`,
 * `error`, `code`, optional `help`, optional `statusCode` — so stack,
 * cause, raw response body, and any non-envelope property of the input
 * are never serialised. Credential-shaped substrings inside `help` and
 * `error` are redacted.
 *
 * The optional `secrets` argument lets a caller thread the credentials
 * resolved from an injected environment (e.g. `MainDependencies.env`)
 * into redaction, so a secret that exists only in the injected env —
 * and not in ambient `process.env` — is still redacted (Fixup B — B3).
 * When omitted, configured secrets are read from `process.env`.
 */
export function formatErrorOutput(value: unknown, mode: OutputMode, secrets?: string[]): string {
  const indent = mode === "pretty" ? 2 : 0;
  const resolvedSecrets = secrets ?? configuredSecrets();

  let payload: Record<string, unknown>;

  const isShapedError =
    value !== null && typeof value === "object" && "message" in value && "code" in value;

  if (isShapedError) {
    const err = value as {
      message: unknown;
      code: unknown;
      errno?: unknown;
      syscall?: unknown;
      help?: unknown;
      statusCode?: unknown;
    };
    const rawError = typeof err.message === "string" ? err.message : String(err.message);
    const isAllowedCode =
      typeof err.code === "string" && SCOUTLINE_ERROR_CODE_SET.has(err.code);
    if (isAllowedCode) {
      payload = {
        success: false,
        error: redactCredentialString(rawError, resolvedSecrets),
        code: err.code,
      };
      if (typeof err.help === "string" && err.help.length > 0) {
        payload.help = redactCredentialString(err.help, resolvedSecrets);
      }
      if (typeof err.statusCode === "number") {
        payload.statusCode = err.statusCode;
      }
    } else {
      payload = {
        success: false,
        error: redactCredentialString(rawError, resolvedSecrets),
        code: isFilesystemSystemError(err) ? "FILE_ERROR" : "UNKNOWN_ERROR",
      };
    }
  } else if (value instanceof Error) {
    payload = {
      success: false,
      error: redactCredentialString(value.message, resolvedSecrets),
      code: "UNKNOWN_ERROR",
    };
  } else {
    payload = {
      success: false,
      error: redactCredentialString(String(value), resolvedSecrets),
      code: "UNKNOWN_ERROR",
    };
  }

  return JSON.stringify(payload, null, indent);
}

// ---------------------------------------------------------------------------
// Pure response builders. These construct plain response objects and perform
// no I/O. They are retained as utility constructors; the side-effecting
// mutable output surface (mode setter/getter, the success/error writers, the
// module-level mode variable, output-mode env mutation, and process
// termination) was removed in P1-10. Command presentation and process writes
// now flow exclusively through `invokeCommand` and the Node Adapter.
// ---------------------------------------------------------------------------

export function success<T>(data: T): SuccessResponse<T> {
  return {
    success: true,
    data,
    timestamp: Date.now(),
  };
}

export function error(message: string, code?: string, help?: string): ErrorResponse {
  return {
    success: false,
    error: message,
    ...(code && { code }),
    ...(help && { help }),
  };
}

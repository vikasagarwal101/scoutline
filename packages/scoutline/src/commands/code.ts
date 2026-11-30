/**
 * Code Mode commands for tool chaining
 *
 * P1-07: each command returns a CommandResult instead of writing
 * directly to stdout/stderr. stdin is read through CommandContext rather
 * than the process stream. No Provider selection is added; Phase 0
 * Code Mode semantics (run, eval, logs, timeout, interfaces, prompt
 * template) are preserved.
 */

import * as fs from "node:fs/promises";
import { extname } from "node:path";
import { ScoutlineError } from "../lib/errors.js";
import { ZaiCodeModeClient } from "../lib/code-mode.js";
import { ValidationError } from "../lib/errors.js";
import { TIMEOUT_MS_MAX } from "../lib/timeout.js";
import type { CommandContext, CommandResult } from "../command-invocation.js";

export interface CodeRunOptions {
  timeout?: number;
  includeLogs?: boolean;
  /**
   * T2b — Credential view: resolved env (injected env + file keys)
   * forwarded to the Code Mode client so a wizard-written key
   * authorises transport without ambient state.
   */
  env?: NodeJS.ProcessEnv;
}

/**
 * Validate the Code Mode `--timeout` flag BEFORE any MCP registration or
 * executor startup (#345).
 *
 * `parseArgs` maps a valueless occurrence (`--timeout`, `--timeout=`,
 * `--timeout ""`, or `--timeout` followed by another option) to the
 * boolean `true`, and keeps the LAST occurrence when the flag repeats.
 * A plain `parseInt` then accepted leading-digit junk (`1000ms` -> 1000),
 * non-integer text (`bogus` -> NaN) and values above Node's native timer
 * ceiling (which `setTimeout` wraps to a ~1 ms timer), so the executor
 * started with a wrong budget or an instant deadline.
 *
 * `undefined` preserves the omitted default (30000 ms, resolved by the
 * client). `false` is the `--no-timeout` spelling: the flag is not
 * documented, so it is treated as omitted, mirroring `--logs` boolean
 * handling. Every other input must be a plain decimal positive integer
 * no greater than {@link TIMEOUT_MS_MAX}; anything else is a
 * `VALIDATION_ERROR` naming the flag, raised before a client exists.
 */
export function parseCodeTimeout(
  raw: string | boolean | undefined,
): number | undefined {
  if (raw === undefined || raw === false) return undefined;
  if (raw === true) {
    throw new ValidationError(
      "Missing --timeout value.",
      `Usage: --timeout <ms>, a positive integer (default: 30000, max: ${TIMEOUT_MS_MAX}).`,
    );
  }
  // ECMAScript `$` without the `m` flag matches only at end of input
  // (the "before a final line terminator" rule is Python/PCRE, not
  // JavaScript), so this full-string check already rejects "1000\n".
  if (!/^\d+$/.test(raw)) {
    throw new ValidationError(
      `Invalid --timeout value "${raw}".`,
      "The value must be a whole number of milliseconds (e.g. 30000), with no suffix or fraction.",
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(
      `Invalid --timeout value "${raw}".`,
      "The value must be a positive safe integer (e.g. 30000), not zero or an oversized digit string.",
    );
  }
  if (value > TIMEOUT_MS_MAX) {
    throw new ValidationError(
      `Invalid --timeout value "${raw}".`,
      `--timeout must be at most ${TIMEOUT_MS_MAX} ms (Node setTimeout limit).`,
    );
  }
  return value;
}

export async function runCodeFile(
  filePath: string,
  options: CodeRunOptions = {},
  context?: CommandContext,
): Promise<CommandResult> {
  const source = await fs.readFile(filePath, "utf8");

  const codeClient = new ZaiCodeModeClient({ env: options.env });
  try {
    const result = extname(filePath) === ".ts"
      ? await codeClient.callToolChain(source, options.timeout, true)
      : await codeClient.callToolChain(source, options.timeout);
    if (result.error !== undefined) throw new ScoutlineError(`Code execution failed: ${result.error}`, "CODE_EXECUTION_ERROR");
    const data = options.includeLogs ? result : result.result;
    return { kind: "data", data };
  } finally {
    await codeClient.close().catch(() => {});
  }
}

export async function evalCode(
  code: string,
  options: CodeRunOptions = {},
  context?: CommandContext,
): Promise<CommandResult> {
  const codeClient = new ZaiCodeModeClient({ env: options.env });
  try {
    const result = await codeClient.callToolChain(code, options.timeout);
    if (result.error !== undefined) throw new ScoutlineError(`Code execution failed: ${result.error}`, "CODE_EXECUTION_ERROR");
    const data = options.includeLogs ? result : result.result;
    return { kind: "data", data };
  } finally {
    await codeClient.close().catch(() => {});
  }
}

export async function printInterfaces(
  options: { env?: NodeJS.ProcessEnv } = {},
  context?: CommandContext,
): Promise<CommandResult> {
  const codeClient = new ZaiCodeModeClient({ env: options.env });
  try {
    const interfaces = await codeClient.getAllInterfaces();
    return { kind: "data", data: interfaces };
  } finally {
    await codeClient.close().catch(() => {});
  }
}

export function printPromptTemplate(context?: CommandContext): CommandResult {
  return { kind: "data", data: ZaiCodeModeClient.getPromptTemplate() };
}

// Help text
export const CODE_HELP = `
Code Mode - Execute JavaScript tool chains

File runs accept erasable TypeScript syntax in .ts files. Eval accepts JavaScript.
JavaScript-valid files use JavaScript semantics; typed files must parse as TypeScript.
TypeScript transforms, imports, JSX and tsconfig are not supported.

Usage:
  scoutline code run <file> [options]
  scoutline code eval <code> [options]
  scoutline code interfaces
  scoutline code prompt

Options:
  --timeout <ms>   Execution timeout (default: 30000, max: ${TIMEOUT_MS_MAX})
  --logs           Include console logs in successful output

Execution failures return CODE_EXECUTION_ERROR (exit 1), including with --logs.

Examples:
  scoutline code run ./chain.ts
  scoutline code eval "return 42;"
  scoutline code interfaces
  scoutline code prompt
`.trim();

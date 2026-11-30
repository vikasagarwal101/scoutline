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
import { stripCodeModeTypes } from "../lib/code-mode-typescript.js";
import { ScoutlineError } from "../lib/errors.js";
import { ZaiCodeModeClient } from "../lib/code-mode.js";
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

export async function runCodeFile(
  filePath: string,
  options: CodeRunOptions = {},
  context?: CommandContext,
): Promise<CommandResult> {
  const source = await fs.readFile(filePath, "utf8");

  const codeClient = new ZaiCodeModeClient({ env: options.env });
  try {
    // Keep registration and guest-name collision checks ahead of parsing, as
    // they are for JavaScript. Reuse this client for the actual chain.
    if (extname(filePath) === ".ts") await codeClient.getAllInterfaces();
    const code = extname(filePath) === ".ts" ? await stripCodeModeTypes(source, options.timeout) : source;
    const result = await codeClient.callToolChain(code, options.timeout);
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
TypeScript transforms, imports, JSX and tsconfig are not supported.

Usage:
  scoutline code run <file> [options]
  scoutline code eval <code> [options]
  scoutline code interfaces
  scoutline code prompt

Options:
  --timeout <ms>   Execution timeout (default: 30000)
  --logs           Include console logs in successful output

Execution failures return CODE_EXECUTION_ERROR (exit 1), including with --logs.

Examples:
  scoutline code run ./chain.ts
  scoutline code eval "return 42;"
  scoutline code interfaces
  scoutline code prompt
`.trim();

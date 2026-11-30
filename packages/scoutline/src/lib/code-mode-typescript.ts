import { Worker } from "node:worker_threads";
import { ScoutlineError } from "./errors.js";

/** Parse in an isolated worker so Node's experimental warning stays local. */
export async function stripCodeModeTypes(source: string, timeout = 30_000): Promise<string> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./code-mode-typescript-worker.js", import.meta.url), {
      workerData: source,
      env: {},
      execArgv: ["--disable-warning=ExperimentalWarning"],
    });
  } catch {
    throw new ScoutlineError("Code execution failed: TypeScript parser failed", "CODE_EXECUTION_ERROR");
  }
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new ScoutlineError("Code execution failed: TypeScript parsing timed out", "CODE_EXECUTION_ERROR")), timeout);
      worker.once("message", (message: { code?: string; error?: string }) => {
        clearTimeout(timer);
        if (message.code !== undefined) resolve(message.code);
        else reject(new ScoutlineError(`Code execution failed: ${message.error ?? "Invalid TypeScript"}`, "CODE_EXECUTION_ERROR"));
      });
      worker.once("error", () => {
        clearTimeout(timer);
        reject(new ScoutlineError("Code execution failed: TypeScript parser failed", "CODE_EXECUTION_ERROR"));
      });
      worker.once("exit", () => {
        clearTimeout(timer);
        reject(new ScoutlineError("Code execution failed: TypeScript parser exited", "CODE_EXECUTION_ERROR"));
      });
    });
  } finally {
    await worker.terminate();
  }
}

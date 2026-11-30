import { stripTypeScriptTypes } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

const prefix = "async function __scoutline__() {\n";
const suffix = "\n}";
try {
  const stripped = stripTypeScriptTypes(prefix + (workerData as string) + suffix);
  if (!stripped.startsWith(prefix) || !stripped.endsWith(suffix)) throw new Error("Invalid TypeScript wrapper");
  parentPort?.postMessage({ code: stripped.slice(prefix.length, -suffix.length) });
} catch {
  // Some valid JavaScript (for example a legacy octal literal) is rejected
  // by the TypeScript parser. Let the existing JavaScript engine decide; its
  // usual execution-error and redaction path handles invalid source.
  parentPort?.postMessage({ code: workerData as string });
}

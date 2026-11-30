import { MessageChannel, Worker } from "node:worker_threads";

export interface CodeModeResult {
  result: unknown;
  logs: string[];
  error?: string;
}

export type ToolRequest = {
  name: string;
  args: Record<string, unknown>;
  ready: SharedArrayBuffer;
};

export type WorkerMessage =
  | { kind: "result"; value: unknown }
  | { kind: "error"; message: string }
  | { kind: "log"; message: string };

type RunOptions = {
  code: string;
  timeout: number;
  typescript?: boolean;
  interfaces: readonly (readonly [string, string])[];
  call: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  close: () => Promise<void>;
};

export async function runCodeModeChain(options: RunOptions): Promise<CodeModeResult> {
  const { port1, port2 } = new MessageChannel();
  const controller = new AbortController();
  const logs: string[] = [];
  const allowedTools = new Set(options.interfaces.map(([name]) => name));
  const pending = new Set<Promise<void>>();
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  let completion: Extract<WorkerMessage, { kind: "result" | "error" }> | undefined;

  function reply(request: ToolRequest, value: { value: unknown } | { error: string }): void {
    if (stopping) return;
    port1.postMessage(value);
    // The guest's worker is blocked until the parent has queued the reply.
    const ready = new Int32Array(request.ready);
    Atomics.store(ready, 0, 1);
    Atomics.notify(ready, 0);
  }

  try {
    worker = new Worker(new URL("./code-mode-worker.js", import.meta.url), {
      env: {},
      execArgv: options.typescript ? ["--disable-warning=ExperimentalWarning"] : [],
      workerData: { port: port2, code: options.code, interfaces: options.interfaces, typescript: options.typescript },
      transferList: [port2],
    });
    worker.on("message", (message: WorkerMessage) => {
      if (message.kind === "log") logs.push(message.message);
      else completion = message;
    });
    worker.once("error", () => {
      completion = { kind: "error", message: "Code Mode worker failed" };
    });
    const exited = new Promise<"exited">(resolve => worker?.once("exit", () => resolve("exited")));
    port1.on("message", (request: ToolRequest) => {
      if (stopping) return;
      if (!allowedTools.has(request.name)) {
        reply(request, { error: "Unknown Code Mode tool" });
        return;
      }
      const call = options.call(request.name, request.args, controller.signal).then(
        value => reply(request, { value }),
        () => reply(request, { error: "MCP tool call failed" }),
      );
      pending.add(call);
      // Catch protocol/serialization failure here so it cannot escape an event handler.
      void call.catch(() => controller.abort()).finally(() => pending.delete(call));
    });

    const deadline = new Promise<"timeout">(resolve => {
      timer = setTimeout(() => resolve("timeout"), options.timeout);
    });
    const outcome = await Promise.race([exited, deadline]);
    if (outcome === "timeout" || pending.size > 0) {
      stopping = true;
      controller.abort(new Error("Code Mode chain ended"));
      // Settle requests and their transports independently of script termination.
      // Stdio close includes waiting for the child process, even after escalation.
      await Promise.allSettled([worker.terminate(), options.close(), ...pending]);
    }
    if (outcome === "timeout") {
      const error = `Script execution timeout after ${options.timeout}ms`;
      return { result: null, logs: [...logs, `[ERROR] Code execution failed: ${error}`], error };
    }
    if (completion?.kind === "result") return { result: completion.value, logs };
    const message = completion?.message ?? "Code Mode worker exited without a result";
    // Never truncate through a credential before invocation redaction can see it.
    const error = message.length <= 4096 ? message : "Code Mode error message exceeded the diagnostic limit";
    return { result: null, logs: [...logs, `[ERROR] Code execution failed: ${error}`], error };
  } catch {
    const error = "Code Mode worker failed";
    return { result: null, logs: [...logs, `[ERROR] Code execution failed: ${error}`], error };
  } finally {
    stopping = true;
    clearTimeout(timer);
    port1.close();
    if (!worker) port2.close();
  }
}

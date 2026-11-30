import { parentPort, receiveMessageOnPort, workerData, type MessagePort } from "node:worker_threads";
import releaseSync from "@jitl/quickjs-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { codeModeInterfaces, toolAccessName } from "./code-mode-interfaces.js";
import type { ToolRequest, WorkerMessage } from "./code-mode-executor.js";

const { port, code, interfaces } = workerData as {
  port: MessagePort;
  code: string;
  interfaces: readonly (readonly [string, string])[];
};

function post(message: WorkerMessage): void {
  parentPort?.postMessage(message);
}

try {
  // The variant publishes CommonJS declarations for its ESM default export.
  const variant = releaseSync as unknown as Parameters<typeof newQuickJSWASMModuleFromVariant>[0];
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  const vm = engine.newContext();
  try {
    vm.runtime.setMemoryLimit(128 * 1024 * 1024);
    // Reserve a finite host log budget independently of the guest heap.
    let remainingLogs = 1024 * 1024;
    const log = vm.newFunction("log", value => {
      if (remainingLogs <= 0) return;
      const message = vm.getString(value).slice(0, remainingLogs);
      remainingLogs -= message.length + 1;
      post({ kind: "log", message });
    });
    log.consume(handle => vm.setProp(vm.global, "__hostLog", handle));

    const call = vm.newFunction("callTool", (name, input) => {
      const args: unknown = JSON.parse(vm.getString(input));
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("MCP tool arguments must be an object");
      }
      const ready = new SharedArrayBuffer(4);
      const state = new Int32Array(ready);
      const request: ToolRequest = { name: vm.getString(name), args: args as Record<string, unknown>, ready };
      port.postMessage(request);
      // Only this worker waits synchronously. The parent can still dispatch MCP
      // and interrupt the worker at the deadline.
      Atomics.wait(state, 0, 0);
      const reply = receiveMessageOnPort(port);
      if (!reply) throw new Error("Missing MCP tool reply");
      return vm.newString(JSON.stringify(reply.message));
    });
    call.consume(handle => vm.setProp(vm.global, "__hostCall", handle));

    // The bridge closures are created before user code is evaluated.
    const tools = interfaces.map(([name]) => [name, ...toolAccessName(name)]);
    vm.unwrapResult(vm.evalCode(`
      (() => {
        const log = globalThis.__hostLog;
        const call = globalThis.__hostCall;
        delete globalThis.__hostLog;
        delete globalThis.__hostCall;
        globalThis.global = globalThis;
        globalThis.__interfaces = ${JSON.stringify(codeModeInterfaces(interfaces.map(([, text]) => text)))};
        const byTool = new Map(${JSON.stringify(interfaces)});
        globalThis.__getToolInterface = name => byTool.get(name) ?? null;
        const stringify = value => typeof value === "object" && value !== null
          ? JSON.stringify(value, null, 2) : String(value);
        globalThis.console = Object.fromEntries(
          [["log", ""], ["error", "[ERROR] "], ["warn", "[WARN] "], ["info", "[INFO] "]]
            .map(([name, prefix]) => [name, (...args) => log(prefix + args.map(stringify).join(" "))])
        );
        for (const [name, namespace, leaf] of ${JSON.stringify(tools)}) {
          const target = globalThis[namespace] ??= Object.create(null);
          target[leaf] = args => {
            const reply = JSON.parse(call(name, JSON.stringify(args || {})));
            if (reply.error) throw new Error(reply.error);
            return reply.value;
          };
        }
      })()
    `, "code-mode-setup.js")).dispose();

    const result = vm.unwrapResult(vm.evalCode(`(async function () {
      const result = await (async function () {
        ${code}
      })();
      return JSON.stringify(result === undefined ? null : result);
    })()`, "code-mode.js"));
    try {
      while (vm.runtime.hasPendingJob()) vm.unwrapResult(vm.runtime.executePendingJobs());
      const state = vm.getPromiseState(result);
      if (state.type === "fulfilled") {
        post({ kind: "result", value: state.value.consume(handle => JSON.parse(vm.getString(handle))) });
      } else if (state.type === "rejected") {
        const message = state.error.consume(handle => vm.dump(handle) as unknown);
        post({ kind: "error", message: message !== null && typeof message === "object" && "message" in message
          ? String(message.message) : String(message) });
      } else {
        // An unresolved guest promise has no events to pump. Keep the worker
        // alive so the parent can report the chain deadline.
        port.ref();
        await new Promise(() => { port.on("message", () => {}); });
      }
    } finally {
      result.dispose();
    }
  } finally {
    vm.dispose();
  }
} catch (error) {
  post({ kind: "error", message: error instanceof Error ? error.message : String(error) });
} finally {
  port.close();
}

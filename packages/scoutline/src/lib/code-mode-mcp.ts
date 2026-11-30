import RefParser from "@apidevtools/json-schema-ref-parser";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { buildMcpCallTemplate } from "./mcp-config.js";
import { codeModeInterfaces, codeModeToolInterface, type CodeModeTool } from "./code-mode-interfaces.js";
import { runCodeModeChain, type CodeModeResult } from "./code-mode-executor.js";

type Template = ReturnType<typeof buildMcpCallTemplate>;
type HttpServer = {
  transport: "http";
  url: string;
  headers: Record<string, string>;
  timeout: number;
};
type StdioServer = {
  transport: "stdio";
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeout: number;
};
type Session = { client: Client; childClosed?: Promise<void> };

// The pinned SDK allows 2 s for EOF, then 2 s for SIGTERM, then sends
// SIGKILL. Keep the join beyond that escalation, but a descendant that
// retains a pipe must not tie the CLI's lifetime to an external process.
const STDIO_CLOSE_EVENT_TIMEOUT_MS = 6000;

async function joinStdioClose(closed: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([closed, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Code Mode stdio close event timed out")),
        STDIO_CLOSE_EVENT_TIMEOUT_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }
}


export interface CodeModeClient {
  readonly closed?: boolean;
  registerManual(template: Template): Promise<{ success: boolean }>;
  callToolChain(code: string, timeout: number): Promise<CodeModeResult>;
  getAllToolsTypeScriptInterfaces(): Promise<string>;
  close(): Promise<void>;
}

async function resolveLocalSchema<T extends Record<string, unknown> | undefined>(schema: T): Promise<T> {
  if (!schema || !JSON.stringify(schema).includes('"$ref"')) return schema;
  try {
    return await RefParser.dereference(structuredClone(schema), {
      resolve: { external: false },
      dereference: { circular: "ignore" },
    }) as T;
  } catch {
    return schema;
  }
}

function toolValue(result: Awaited<ReturnType<Client["callTool"]>>): unknown {
  const structured = result.structuredContent;
  if (structured != null) {
    if (typeof structured === "object" && "result" in structured &&
      Object.keys(structured).length === 1 && Object.hasOwn(structured, "result")) {
      const inner = structured.result;
      // FastMCP wraps non-object results in a single-key envelope.
      if (inner === null || typeof inner !== "object" || Array.isArray(inner)) return inner;
    }
    return structured;
  }
  if (result.structured_output != null) return result.structured_output;
  if (!Array.isArray(result.content)) return result;
  const values = result.content.map(item => {
    if (item.type !== "text") return item;
    try { return JSON.parse(item.text) as unknown; } catch {
      const number = Number(item.text);
      return Number.isFinite(number) ? number : item.text;
    }
  });
  return values.length === 1 ? values[0] : values;
}

/** Owns the MCP sessions for one Code Mode invocation. */
export class DirectCodeModeClient implements CodeModeClient {
  private readonly sessions = new Set<Session>();
  private readonly tools = new Map<string, { metadata: CodeModeTool; client: Client; remoteName: string; timeout: number }>();
  private closing?: Promise<void>;

  async registerManual(template: Template): Promise<{ success: boolean }> {
    const namespace = template.name.replace(/[^\w]/g, "_");
    try {
      // These configurations are constructed by buildMcpCallTemplate, never by guest code.
      const servers = template.config.mcpServers as Record<string, HttpServer | StdioServer>;
      for (const [serverName, server] of Object.entries(servers)) {
        const { client } = await this.connect(server);
        const timeout = server.timeout * 1000;
        // Match the existing UTCP discovery surface. Following cursors here
        // would extend registration beyond its existing per-server request.
        const list = await client.listTools(undefined, { timeout });
        for (const tool of list.tools) {
          const name = `${namespace}.${serverName}.${tool.name}`;
          const [inputs, outputs] = await Promise.all([
            resolveLocalSchema(tool.inputSchema),
            resolveLocalSchema(tool.outputSchema),
          ]);
          this.tools.set(name, {
            metadata: { name, description: tool.description ?? "", inputs, outputs },
            client, remoteName: tool.name, timeout,
          });
        }
      }
      return { success: true };
    } catch {
      // The wrapper owns public classification, including its bounded auth probe.
      // An incomplete cleanup must not replace the registration sentinel.
      await this.close().catch(() => undefined);
      return { success: false };
    }
  }

  private async connect(server: HttpServer | StdioServer): Promise<Session> {
    const client = new Client({ name: "scoutline-code-mode", version: "1.0.0" });
    const timeout = server.timeout * 1000;
    const session: Session = { client };
    this.sessions.add(session);
    if (server.transport === "stdio") {
      const transport = new StdioClientTransport({
        command: server.command,
        args: server.args,
        cwd: server.cwd,
        env: { ...process.env, ...server.env } as Record<string, string>,
        stderr: process.env.UTCP_MCP_CHILD_STDERR === "inherit" ? "inherit" : "ignore",
      });
      const closed = new Promise<void>(resolve => { client.onclose = resolve; });
      const connecting = client.connect(transport, { timeout });
      // start() spawns synchronously. A failed spawn with no PID has no child to join.
      if (transport.pid !== null && transport.pid !== undefined) session.childClosed = closed;
      await connecting;
    } else {
      const transport = new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: server.headers },
        reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1.5, maxReconnectionDelay: 30000 },
      });
      await client.connect(transport, { timeout });
    }
    return session;
  }

  async getAllToolsTypeScriptInterfaces(): Promise<string> {
    return codeModeInterfaces([...this.tools.values()].map(({ metadata }) => codeModeToolInterface(metadata)));
  }

  async callToolChain(code: string, timeout: number): Promise<CodeModeResult> {
    const interfaces = [...this.tools.values()].map(({ metadata }) => [metadata.name, codeModeToolInterface(metadata)] as const);
    return runCodeModeChain({
      code, timeout, interfaces, close: () => this.close(),
      call: async (name, args, signal) => {
        const tool = this.tools.get(name);
        if (!tool) throw new Error("Unknown Code Mode tool");
        return toolValue(await tool.client.callTool({ name: tool.remoteName, arguments: args }, undefined, { signal, timeout: tool.timeout }));
      },
    });
  }

  get closed(): boolean {
    return this.closing !== undefined;
  }

  close(): Promise<void> {
    return this.closing ??= this.closeSessions();
  }

  private async closeSessions(): Promise<void> {
    const sessions = [...this.sessions];
    this.sessions.clear();
    this.tools.clear();
    const results = await Promise.allSettled(sessions.map(async ({ client, childClosed }) => {
      // The SDK can resolve close() after sending SIGKILL, before the child has exited.
      const closing = await Promise.allSettled([
        client.close(),
        childClosed && joinStdioClose(childClosed),
      ]);
      if (closing.some(result => result.status === "rejected")) throw new Error("MCP session close failed");
    }));
    if (results.some(result => result.status === "rejected")) throw new Error("Code Mode MCP cleanup failed");
  }
}

import RefParser from "@apidevtools/json-schema-ref-parser";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { buildMcpCallTemplate } from "./mcp-config.js";
import { codeModeInterfaces, codeModeToolInterface, toolAccessName, type CodeModeTool } from "./code-mode-interfaces.js";
import { runCodeModeChain, type CodeModeResult } from "./code-mode-executor.js";
import { ValidationError } from "./errors.js";
import type { Tool } from "./mcp-tool.js";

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
type Server = HttpServer | StdioServer;
type Session = { client: Client; ready: Promise<void>; childClosed?: Promise<void>; closing?: Promise<void> };
type ServerSlot = { config: Server; current?: Session; draining?: Promise<void> };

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


// Match @utcp/mcp 1.2.0's classifier. The typed MCP cases must precede
// message checks so text from a protocol/application error cannot cause replay.
function sessionFailure(error: unknown): "transient" | "auth" | "timeout" | undefined {
  if (error instanceof McpError) {
    if (error.code === ErrorCode.ConnectionClosed && /\bconnection closed\b/i.test(error.message)) return "transient";
    return error.code === ErrorCode.RequestTimeout ? "timeout" : undefined;
  }
  if (error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403)) return "auth";
  const message = String((error as { message?: unknown } | null | undefined)?.message ?? error).toLowerCase();
  if (/\b(?:http[ _-]?)?40[13]\b|unauthorized|forbidden|authentication|authorization|invalid[ _-]?token/.test(message)) return "auth";
  if (message.includes("timed out") || message.includes("-32001")) return "timeout";
  if (/closed|disconnected|econnreset|etimedout|already initialized/.test(message)) return "transient";
  return undefined;
}

export interface CodeModeClient {
  readonly closed?: boolean;
  registerManual(template: Template): Promise<{ success: boolean }>;
  callToolChain(code: string, timeout: number, typescript?: boolean): Promise<CodeModeResult>;
  getAllToolsTypeScriptInterfaces(filter?: string): Promise<string>;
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

/**
 * Fixed text for a host-call rejection. The executor answers every rejected
 * host call with this same safe message, so a tool-declared failure reaches
 * guest code as a catchable `Error` — never as the provider's diagnostic
 * text, which stays out of guest space.
 */
const TOOL_CALL_FAILURE = "MCP tool call failed";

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
    // Blank success text is a value, not a number: `Number("")` and
    // `Number("   ")` are 0, which reported an empty result as a real 0.
    // (typeof guard: a spec-violating non-string `text` keeps the old path.)
    if (typeof item.text === "string" && item.text.trim() === "") return item.text;
    try { return JSON.parse(item.text) as unknown; } catch {
      const number = Number(item.text);
      return Number.isFinite(number) ? number : item.text;
    }
  });
  return values.length === 1 ? values[0] : values;
}

/**
 * Legacy UTCP result mapping. Unlike Code Mode, blank text is numeric zero
 * and a declared MCP tool error is returned as an ordinary value.
 */
function legacyToolValue(result: Awaited<ReturnType<Client["callTool"]>>): unknown {
  const structured = result.structuredContent;
  if (structured != null) {
    if (typeof structured === "object" && "result" in structured &&
      Object.keys(structured).length === 1 && Object.hasOwn(structured, "result")) {
      const inner = structured.result;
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
  private readonly tools = new Map<string, { metadata: CodeModeTool; server: ServerSlot; remoteName: string; publicName: string; template?: Template }>();
  private closing?: Promise<void>;

  async registerManual(template: Template): Promise<{ success: boolean }> {
    const namespace = template.name.replace(/[^\w]/g, "_");
    try {
      // These configurations are constructed by buildMcpCallTemplate, never by guest code.
      const servers = template.config.mcpServers as Record<string, Server>;
      for (const [serverName, config] of Object.entries(servers)) {
        const server: ServerSlot = { config };
        const timeout = config.timeout * 1000;
        // Preserve first-page discovery. Only reconnect when the operation fails
        // with a legacy transient session error.
        const list = await this.withSession(server, client => client.listTools(undefined, { timeout }));
        for (const tool of list.tools) {
          const name = `${namespace}.${serverName}.${tool.name}`;
          const [inputs, outputs] = await Promise.all([
            resolveLocalSchema(tool.inputSchema),
            resolveLocalSchema(tool.outputSchema),
          ]);
          this.tools.set(name, {
            metadata: { name, description: tool.description ?? "", inputs, outputs },
            server, remoteName: tool.name,
            publicName: `${template.name}.${serverName}.${tool.name}`,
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

  private connect(server: Server, signal?: AbortSignal): Session {
    const client = new Client({ name: "scoutline-code-mode", version: "1.0.0" });
    const options = { timeout: server.timeout * 1000, signal };
    let session: Session;
    if (server.transport === "stdio") {
      const transport = new StdioClientTransport({
        command: server.command,
        args: server.args,
        cwd: server.cwd,
        env: { ...process.env, ...server.env } as Record<string, string>,
        stderr: process.env.UTCP_MCP_CHILD_STDERR === "inherit" ? "inherit" : "ignore",
      });
      const closed = new Promise<void>(resolve => { client.onclose = resolve; });
      session = { client, ready: client.connect(transport, options) };
      // start() spawns synchronously. A failed spawn with no PID has no child to join.
      if (transport.pid !== null && transport.pid !== undefined) session.childClosed = closed;
    } else {
      const transport = new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: server.headers },
        reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1.5, maxReconnectionDelay: 30000 },
      });
      session = { client, ready: client.connect(transport, options) };
    }
    // Publish ownership before awaiting the handshake, so deadline cleanup
    // includes a reconnect even when initialization has not answered.
    this.sessions.add(session);
    return session;
  }

  private assertActive(signal?: AbortSignal): void {
    signal?.throwIfAborted();
    if (this.closed) throw new Error("Code Mode MCP client is shutting down");
  }

  private async withSession<T>(
    server: ServerSlot, operation: (client: Client) => Promise<T>, signal?: AbortSignal,
    replay = true,
  ): Promise<T> {
    let previousError: unknown;
    for (let attempt = 0; ; attempt++) {
      this.assertActive(signal);
      try {
        while (server.draining) await server.draining;
      } catch (cleanupError) {
        throw previousError ?? cleanupError;
      }
      this.assertActive(signal);
      let session: Session | undefined;
      try {
        session = server.current ??= this.connect(server.config, signal);
        await session.ready;
        this.assertActive(signal);
        if (server.current !== session) throw new Error("MCP session was replaced");
        return await operation(session.client);
      } catch (error) {
        if (signal?.aborted || this.closed) throw error;
        const failure = sessionFailure(error);
        if (session && failure) {
          try {
            await this.evictSession(server, session);
          } catch {
            // A failed close cannot prove a safe redial. Keep the MCP error
            // (and the registration sentinel's auth probe) authoritative.
            throw error;
          }
        }
        if (!replay || failure !== "transient" || attempt === 1 || signal?.aborted || this.closed) throw error;
        // Preserve the legacy replay: a connection failure does not establish
        // whether a tool already ran. Never replay more than once per operation.
        previousError = error;
      }
    }
  }

  private evictSession(server: ServerSlot, session: Session): Promise<void> {
    if (server.current !== session) {
      // A concurrent operation may already have evicted this exact session.
      // Do not clear the slot or close the replacement on a stale failure.
      return session.closing ?? Promise.reject(new Error("MCP session ownership changed"));
    }
    server.current = undefined;
    const draining = this.closeSession(session);
    server.draining = draining;
    void draining.then(() => {
      if (server.draining === draining) server.draining = undefined;
    }, () => {
      // Keep a failed drain in the slot so another call cannot redial it.
    });
    return draining;
  }

  /**
   * The catalog the guest registers. It is resolved with the worker's own
   * name mapping: two advertised names that claim one guest property would
   * leave the later registration answering for both, so discovery fails here
   * for interfaces and chains alike, before any guest code can run.
   */
  private toolCatalog(): { name: string; publicName: string; accessName: string; metadata: CodeModeTool }[] {
    const entries = [...this.tools.values()].map(({ metadata, publicName }) => ({
      name: metadata.name,
      publicName,
      accessName: toolAccessName(metadata.name).join("."),
      metadata,
    }));
    const access = new Map<string, string>();
    for (const { name, accessName } of entries) {
      const claimant = access.get(accessName);
      if (claimant !== undefined) {
        // Name the tools as advertised. The public envelope redacts a
        // credential from that text, but not from its mapped guest name,
        // where punctuation is already normalized.
        const [first, second] = [claimant, name].sort();
        throw new ValidationError(
          `Code Mode tool discovery failed: "${first}" and "${second}" both map to one guest name`,
          "Ask the MCP server operator to rename one of the conflicting tools. If the collision comes from a custom Vision server, disable it with Z_AI_VISION_MCP=0.",
        );
      }
      access.set(accessName, name);
    }
    return entries;
  }

  private toolInterfaces(): (readonly [string, string])[] {
    return this.toolCatalog().map(({ name, metadata }) => [name, codeModeToolInterface(metadata)] as const);
  }

  async getAllToolsTypeScriptInterfaces(filter?: string): Promise<string> {
    // Collision validation is catalog-wide: toolCatalog() runs over every
    // discovered tool before the presentation filter selects which generated
    // interfaces to publish, so filtering can never make a colliding catalog
    // appear valid on this surface alone.
    const catalog = this.toolCatalog();
    const needle = typeof filter === "string" && filter.length > 0 ? filter.toLowerCase() : undefined;
    // Plain discovery matches the dotted public name. The TypeScript surface
    // prints the sanitized access name instead, so accept both spellings.
    const selected = needle === undefined
      ? catalog
      : catalog.filter(({ publicName, accessName }) =>
        publicName.toLowerCase().includes(needle) || accessName.toLowerCase().includes(needle));
    return codeModeInterfaces(selected.map(({ metadata }) => codeModeToolInterface(metadata)));
  }

  async callToolChain(code: string, timeout: number, typescript = false): Promise<CodeModeResult> {
    const interfaces = this.toolInterfaces();
    return runCodeModeChain({
      code, timeout, typescript, interfaces, close: () => this.close(),
      call: async (name, args, signal) => {
        const tool = this.tools.get(name);
        if (!tool) throw new Error("Unknown Code Mode tool");
        const timeout = tool.server.config.timeout * 1000;
        const result = await this.withSession(tool.server, client =>
          client.callTool({ name: tool.remoteName, arguments: args }, undefined, { signal, timeout }), signal);
        // Classify a tool-declared failure AFTER withSession returns. Inside the
        // session operation its text would reach `sessionFailure`, where a
        // transient-looking application message ("connection closed") reads as a
        // transport failure and triggers an eviction plus a replay; an auth- or
        // timeout-shaped message would evict the session without the replay.
        // The executor turns this rejection into its fixed safe guest error.
        if (result.isError === true) throw new Error(TOOL_CALL_FAILURE);
        return toolValue(result);
      },
    });
  }

  get closed(): boolean {
    return this.closing !== undefined;
  }

  /**
   * Legacy Z.AI registration: discover every server, collect every failure,
   * and keep the existing Code Mode registration path independent.
   */
  async registerLegacyManual(template: Template): Promise<{ success: boolean; errors: string[] }> {
    const namespace = template.name.replace(/[^\w]/g, "_");
    const registeredTemplate = { ...template, name: namespace };
    const servers = template.config.mcpServers as Record<string, Server>;
    const errors: string[] = [];
    for (const [serverName, config] of Object.entries(servers)) {
      const server: ServerSlot = { config };
      try {
        const timeout = config.timeout * 1000;
        const list = await this.withSession(server, client => client.listTools(undefined, { timeout }));
        for (const tool of list.tools) {
          const name = `${namespace}.${serverName}.${tool.name}`;
          const [inputs, outputs] = await Promise.all([
            resolveLocalSchema(tool.inputSchema),
            resolveLocalSchema(tool.outputSchema),
          ]);
          this.tools.set(name, {
            metadata: { name, description: tool.description ?? "", inputs, outputs },
            server,
            remoteName: tool.name,
            publicName: `${template.name}.${serverName}.${tool.name}`,
            template: registeredTemplate,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`Server '${serverName}': ${message}`);
      }
    }
    if (errors.length > 0) {
      await this.close().catch(() => undefined);
      return { success: false, errors };
    }
    return { success: true, errors: [] };
  }

  /** Internal discovery metadata; ZaiMcpClient redacts it at the outward boundary. */
  async getTools(): Promise<Tool[]> {
    return [...this.tools.values()].map(({ metadata, template }) => ({
      name: metadata.name,
      description: metadata.description,
      inputs: metadata.inputs ?? {},
      outputs: metadata.outputs ?? {},
      tags: [],
      tool_call_template: template as Tool["tool_call_template"],
    }));
  }

  /** Invoke through the legacy wrapper, which alone owns tools/call replay. */
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw new Error("Unknown MCP tool");
    const timeout = tool.server.config.timeout * 1000;
    const result = await this.withSession(
      tool.server,
      client => client.callTool({ name: tool.remoteName, arguments: args }, undefined, { signal, timeout }),
      signal,
      false,
    ).catch(error => {
      // The legacy wrapper already retries ECONNRESET. Translate only the
      // session layer's confirmed transient class, never application text.
      if (sessionFailure(error) === "transient") throw new Error("ECONNRESET: MCP Connection closed");
      throw error;
    });
    return legacyToolValue(result);
  }

  close(): Promise<void> {
    return this.closing ??= this.closeSessions();
  }

  private closeSession(session: Session): Promise<void> {
    return session.closing ??= this.finishSessionClose(session);
  }

  private async finishSessionClose(session: Session): Promise<void> {
    const { client, childClosed } = session;
    // The SDK can resolve close() after sending SIGKILL, before the child has exited.
    const closing = await Promise.allSettled([
      client.close(),
      childClosed && joinStdioClose(childClosed),
    ]);
    if (closing.some(result => result.status === "rejected")) throw new Error("MCP session close failed");
    this.sessions.delete(session);
  }

  private async closeSessions(): Promise<void> {
    this.tools.clear();
    const results = await Promise.allSettled([...this.sessions].map(session => this.closeSession(session)));
    this.sessions.clear();
    if (results.some(result => result.status === "rejected")) throw new Error("Code Mode MCP cleanup failed");
  }
}

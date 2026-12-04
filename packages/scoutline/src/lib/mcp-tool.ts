/** Structural MCP tool metadata retained after removing the UTCP runtime. */
export type McpJsonSchema = Record<string, unknown>;

export interface McpCallTemplate {
  name: string;
  call_template_type: string;
  config: { mcpServers: Record<string, unknown> };
  register_resources_as_tools: boolean;
  [key: string]: unknown;
}

/**
 * Public and persisted tool shape historically supplied by @utcp/sdk.
 * Keep the legacy `inputs`/`outputs` names: they are cache and CLI contracts,
 * not the MCP wire schema's `inputSchema`/`outputSchema` spellings.
 */
export interface Tool {
  name: string;
  description: string;
  inputs: McpJsonSchema;
  outputs: McpJsonSchema;
  tags: string[];
  average_response_size?: number;
  tool_call_template: McpCallTemplate;
  [key: string]: unknown;
}

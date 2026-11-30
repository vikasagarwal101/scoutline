/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Prompt and tool interface formatting adapted from UTCP Code Mode.
 * https://github.com/universal-tool-calling-protocol/code-mode
 */
export const CODE_MODE_PROMPT = `
## Scoutline Code Mode Tool Usage Guide

Scoutline Code Mode runs JavaScript in a QuickJS worker with access to registered MCP tools. Follow this workflow:

### 1. Tool Discovery Phase
**Always start by discovering available tools:**
- Tools are organized by manual namespace (e.g., \`manual_name.tool_name\`)
- Use hierarchical access patterns: \`manual.tool({ param: value })\` (synchronous, no await)
- Multiple manuals can contain tools with the same name - namespaces prevent conflicts

### 2. Interface Introspection
**Understand tool contracts before using them:**
- Access \`__interfaces\` to see all available TypeScript interface definitions
- Use \`__getToolInterface('manual.tool')\` to get specific tool interfaces
- Interfaces show required inputs, expected outputs, and descriptions
- Look for "Access as: manual.tool(args)" comments for usage patterns

### 3. Code Execution Guidelines
**When writing code for \`callToolChain\`:**
- Your code runs as the body of an \`async function\`. Use \`return\` to return the final result.
- Use \`manual.tool({ param: value })\` syntax for all tool calls. Tool calls are synchronous from your perspective (no await needed) - the host bridges async work transparently. \`await manual.tool(...)\` also works if you prefer.
- \`async\`/\`await\` syntax is supported. Top-level \`await\` works directly inside your code.
- You have access to standard JavaScript globals: \`console\`, \`JSON\`, \`Math\`, \`Date\`, etc.
- Console output is capped per run and may be truncated. Use \`--logs\` to return the captured logs alongside the \`result\`.
- Build properly structured input objects based on interface definitions.
- Handle errors appropriately with try/catch blocks.
- Chain tool calls by using results from previous calls.

### 4. Best Practices
- **Discover first, code second**: Always explore available tools before writing execution code
- **Respect namespaces**: Use full \`manual.tool\` names to avoid conflicts
- **Parse interfaces**: Use interface information to construct proper input objects
- **Error handling**: Wrap tool calls in try/catch for robustness
- **Data flow**: Chain tools by passing outputs as inputs to subsequent tools

### 5. Available Runtime Context
- \`__interfaces\`: String containing all TypeScript interface definitions
- \`__getToolInterface(toolName)\`: Function to get specific tool interface
- All registered tools as \`manual.tool\` functions
- Standard JavaScript built-ins for data processing

Remember: Always discover and understand available tools before attempting to use them in code execution.
`.trim();

type Schema = Record<string, unknown>;

export interface CodeModeTool {
  name: string;
  description: string;
  inputs: Schema;
  outputs?: Schema;
}

export function sanitizeToolSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^[0-9]/, "_$&");
}

export function toolAccessName(name: string): [string, string] {
  const [manual = "", ...rest] = name.split(".");
  return [sanitizeToolSegment(manual), rest.map(sanitizeToolSegment).join("_")];
}

function comment(text: string): string {
  return text.replace(/\*\//g, "*\\/").replace(/\n/g, " ");
}

function asSchema(value: unknown): Schema {
  return value !== null && typeof value === "object" ? value as Schema : {};
}

function memberName(name: string): string {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function literalType(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(literalType).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    return `{ ${Object.entries(value).map(([key, item]) => `${memberName(key)}: ${literalType(item)}`).join("; ")} }`;
  }
  return JSON.stringify(value) ?? "never";
}

function propertyType(value: unknown): string {
  if (value === false) return "never";
  if (value === true) return "unknown";
  const schema = asSchema(value);
  if (Array.isArray(schema.enum)) return schema.enum.map(literalType).join(" | ") || "never";
  switch (schema.type) {
    case "object":
      return schema.properties ? `{ ${fields(schema).map(
        ([name, optional, type]) => `${memberName(name)}${optional}: ${type}`,
      ).join("; ")} }` : "{ [key: string]: any }";
    case "array":
      if (Array.isArray(schema.items)) {
        const min = typeof schema.minItems === "number" ? Math.max(0, Math.min(schema.minItems, schema.items.length)) : 0;
        const max = typeof schema.maxItems === "number" ? Math.max(0, Math.min(schema.maxItems, schema.items.length)) : schema.items.length;
        const entries = schema.items.slice(0, max).map((item, index) => index < min ? propertyType(item) : `(${propertyType(item)})?`);
        if (schema.additionalItems !== false && !(typeof schema.maxItems === "number" && schema.maxItems <= schema.items.length)) {
          entries.push(`...${schema.additionalItems && typeof schema.additionalItems === "object" ? `(${propertyType(schema.additionalItems)})` : "unknown"}[]`);
        }
        return `[${entries.join(", ")}]`;
      }
      return schema.items ? `(${propertyType(schema.items)})[]` : "any[]";
    default:
      return (Array.isArray(schema.type) ? schema.type : [schema.type]).map(type => {
        if (type === "integer") return "number";
        if (type === "array") return "any[]";
        return ["string", "number", "boolean", "null", "object"].includes(String(type)) ? String(type) : "any";
      }).join(" | ");
  }
}

function fields(schema: Schema): [string, string, string, string][] {
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(asSchema(schema.properties)).map(([name, value]) => {
    const field = asSchema(value);
    return [name, required.includes(name) ? "" : "?", propertyType(field),
      typeof field.description === "string" ? field.description : ""];
  });
}

function interfaceBody(schema: Schema | undefined): string {
  const properties = schema?.type === "object" ? fields(schema) : [];
  return properties.length ? properties.map(([name, optional, type, description]) =>
    `${description ? `    /** ${comment(description)} */\n` : ""}    ${memberName(name)}${optional}: ${type};`,
  ).join("\n") : "    [key: string]: any;";
}

export function codeModeToolInterface(tool: CodeModeTool): string {
  const [namespace, name] = toolAccessName(tool.name);
  return `

namespace ${namespace} {
  interface ${name}Input {
${interfaceBody(tool.inputs)}
  }

  interface ${name}Output {
${interfaceBody(tool.outputs)}
  }
}

/**
 * ${comment(tool.description)}
 * Tags:\x20
 * Access as: ${namespace}.${name}(args)
 */`;
}

export function codeModeInterfaces(interfaces: readonly string[]): string {
  return `// Auto-generated TypeScript interfaces for UTCP tools\n${interfaces.join("\n\n")}`;
}

import type { Tool } from "@modelcontextprotocol/client";

// A tool in the chat-completions "function" format that Groq (like OpenAI)
// accepts in the `tools` request field.
export type FunctionTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

// Groq's function names "Must be a-z, A-Z, 0-9, or contain underscores and
// dashes, with a maximum length of 64" (groq-sdk, FunctionDefinition.name).
export const MAX_TOOL_NAME_LENGTH = 64;

// The name the model sees for a server's tool: `blog__create_post`.
// Tool names are only unique within one server, and the model sees one flat
// list, so the server name goes in front: two servers can never collide and
// the model (and you, reading the log) can see where each call goes. The
// result is cut down to the characters and length Groq accepts; the cut is
// deterministic, so the same tool always gets the same name.
export function prefixedToolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, MAX_TOOL_NAME_LENGTH);
}

// The LLM never speaks MCP: it only sees tools in its own API's format. So the
// host translates each tool it discovered with tools/list. An MCP tool's
// `inputSchema` is already a JSON Schema object, which is exactly what the
// function format's `parameters` expects, so it passes through; only the
// `$schema` dialect marker is dropped, as it tells the model nothing.
// `annotations` (readOnlyHint, destructiveHint, ...) have no place in the
// function format and are hints for the host, not the model: they stay on our
// side and drive the confirmation policy (see confirm.ts).
export function toFunctionTool(tool: Tool, name = tool.name): FunctionTool {
  const parameters: Record<string, unknown> = { ...tool.inputSchema };
  delete parameters.$schema;
  return {
    type: "function",
    function: {
      name,
      description: tool.description ?? tool.title ?? tool.annotations?.title ?? "",
      parameters,
    },
  };
}

// Every tool definition is sent with every LLM request and counts against
// the model's token limits. A token is roughly four characters of English or
// JSON, so chars/4 is a fair estimate; the real count depends on the model.
export function definitionSize(tools: FunctionTool[]): { chars: number; approxTokens: number } {
  return textSize(tools.length === 0 ? "" : JSON.stringify(tools));
}

export function textSize(text: string): { chars: number; approxTokens: number } {
  return { chars: text.length, approxTokens: Math.ceil(text.length / 4) };
}

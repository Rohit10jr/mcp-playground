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

// The LLM never speaks MCP: it only sees tools in its own API's format. So the
// host translates each tool it discovered with tools/list. An MCP tool's
// `inputSchema` is already a JSON Schema object, which is exactly what the
// function format's `parameters` expects, so it passes through; only the
// `$schema` dialect marker is dropped, as it tells the model nothing.
// `annotations` (readOnlyHint, destructiveHint, ...) have no place in the
// function format and are hints for the host, not the model: they stay on our
// side and drive the confirmation policy (see confirm.ts).
export function toFunctionTool(tool: Tool): FunctionTool {
  const parameters: Record<string, unknown> = { ...tool.inputSchema };
  delete parameters.$schema;
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description ?? tool.title ?? tool.annotations?.title ?? "",
      parameters,
    },
  };
}

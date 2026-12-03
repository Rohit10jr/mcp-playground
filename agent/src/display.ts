import { needsConfirmation } from "./confirm.ts";
import type { LoopEvent } from "./loop.ts";
import type { McpConnections } from "./mcp.ts";

const MAX_RESULT_LENGTH = 200;

export function compact(text: string, max = MAX_RESULT_LENGTH): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}... (${oneLine.length} chars)` : oneLine;
}

export function describeServers(mcp: McpConnections): string[] {
  return mcp.servers.map(({ config, client }) => {
    const info = client.getServerVersion();
    const server = info ? `, server ${info.name} ${info.version}` : "";
    return `  ${config.name}  ${config.url}  (MCP ${client.getNegotiatedProtocolVersion() ?? "?"}${server})`;
  });
}

// Servers that were skipped, shown at startup.
export function describeProblems(mcp: McpConnections): string[] {
  return mcp.failures.map(({ name, message }) => `Skipped "${name}": ${message}`);
}

export function describeTools(mcp: McpConnections): string[] {
  const width = Math.max(0, ...mcp.tools.map(({ name }) => name.length));
  return mcp.tools.map(({ name, tool }) => {
    const policy = needsConfirmation(tool.annotations) ? "asks for confirmation" : "runs without asking";
    return `  ${name.padEnd(width)}  ${policy}`;
  });
}

// Lines to print for one loop event. The compact lines always show what the
// host does on the model's behalf, under the name the model used; verbose
// mode adds the raw JSON exchanged with the LLM and with the MCP server,
// where the server's own tool name appears.
export function formatEvent(event: LoopEvent, verbose: boolean): string[] {
  switch (event.type) {
    case "llm_request":
      return verbose ? [heading("request to the LLM"), json({ messages: event.messages, tools: event.tools })] : [];
    case "llm_reply":
      return verbose ? [heading("reply from the LLM"), json(event.message)] : [];
    case "tool_call":
      return [
        ...(verbose ? [heading(`MCP tools/call to ${event.server}`), json({ name: event.tool, arguments: event.args })] : []),
        `  -> ${event.name} ${JSON.stringify(event.args)}`,
      ];
    case "tool_result": {
      const label = event.isError ? " (tool error)" : "";
      return [
        ...(verbose ? [heading(`MCP result from ${event.server}`), event.text] : []),
        `  <- ${event.name}${label}: ${compact(event.text)}`,
      ];
    }
    case "tool_declined":
      return [`  -- ${event.name} declined, not called`];
    case "tool_failed":
      return [`  !! ${event.name} failed: ${event.message}`];
  }
}

function heading(title: string): string {
  return `--- ${title} ---`;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

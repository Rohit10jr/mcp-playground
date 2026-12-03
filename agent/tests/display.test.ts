import { describe, expect, it } from "vitest";
import type { Client, Tool } from "@modelcontextprotocol/client";
import { compact, formatEvent, toolSummary } from "../src/display.ts";
import { nameTools } from "../src/mcp.ts";
import { definitionSize, prefixedToolName, toFunctionTool } from "../src/tools.ts";

describe("compact", () => {
  it("puts text on one line", () => {
    expect(compact('{\n  "id": "p1"\n}')).toBe('{ "id": "p1" }');
  });

  it("truncates long text and says how long it was", () => {
    expect(compact("x".repeat(250), 10)).toBe("xxxxxxxxxx... (250 chars)");
  });
});

describe("formatEvent", () => {
  it("shows a tool call and its result in one line each, under the prefixed name", () => {
    const call = { type: "tool_call", server: "blog", name: "blog__get_post", tool: "get_post", args: { id: "p1" } } as const;
    expect(formatEvent(call, false)).toEqual(['  -> blog__get_post {"id":"p1"}']);
    expect(
      formatEvent(
        { type: "tool_result", server: "blog", name: "blog__get_post", tool: "get_post", text: "Post not found", isError: true },
        false,
      ),
    ).toEqual(["  <- blog__get_post (tool error): Post not found"]);
  });

  it("shows the server's own tool name in the verbose MCP call", () => {
    const call = { type: "tool_call", server: "blog", name: "blog__get_post", tool: "get_post", args: { id: "p1" } } as const;
    expect(formatEvent(call, true).slice(0, 2)).toEqual([
      "--- MCP tools/call to blog ---",
      JSON.stringify({ name: "get_post", arguments: { id: "p1" } }, null, 2),
    ]);
  });

  it("shows LLM traffic only in verbose mode", () => {
    const event = { type: "llm_reply", message: { role: "assistant", content: "Hi" } } as const;
    expect(formatEvent(event, false)).toEqual([]);
    expect(formatEvent(event, true)).toEqual([
      "--- reply from the LLM ---",
      JSON.stringify({ role: "assistant", content: "Hi" }, null, 2),
    ]);
  });
});

describe("toolSummary", () => {
  const available: Tool[] = ["search", "fetch", "create_page"].map((name) => ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: "object" },
  }));
  const config = { name: "notion", url: "https://notion.test/mcp", auth: "oauth" as const };
  const size = (tools: Tool[]) =>
    definitionSize(tools.map((tool) => toFunctionTool(tool, prefixedToolName("notion", tool.name)))).approxTokens;

  it("shows offered vs available tools and the approximate size sent to the model", () => {
    const tools = nameTools("notion", available.slice(0, 1));
    const summary = toolSummary({ config, client: {} as Client, available, tools, warnings: [] });
    expect(summary).toMatch(/^notion: 1 of 3 tools offered, tool definitions ~\d+ tokens \(\d+ chars; approximate, chars\/4\)/);
    expect(summary).toContain(`~${size(available.slice(0, 1))} tokens`);
    expect(summary).toContain(`(all 3 would be ~${size(available)} tokens)`);
  });

  it("leaves out the comparison when every tool is offered", () => {
    const summary = toolSummary({ config, client: {} as Client, available, tools: nameTools("notion", available), warnings: [] });
    expect(summary).not.toContain("would be");
  });
});

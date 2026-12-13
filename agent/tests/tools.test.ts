import type { Tool } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { definitionSize, MAX_TOOL_NAME_LENGTH, prefixedToolName, toFunctionTool } from "../src/tools.ts";

describe("toFunctionTool", () => {
  it("maps name, description and inputSchema to the function format", () => {
    const tool: Tool = {
      name: "get_post",
      title: "Get post",
      description: "Get one blog post by id.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "The post's id" } },
        required: ["id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    };

    expect(toFunctionTool(tool)).toEqual({
      type: "function",
      function: {
        name: "get_post",
        description: "Get one blog post by id.",
        parameters: {
          type: "object",
          properties: { id: { type: "string", description: "The post's id" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
    });
  });

  it("keeps an empty input schema for a tool without arguments", () => {
    const tool: Tool = {
      name: "list_posts",
      description: "List every blog post.",
      inputSchema: { type: "object", properties: {} },
    };

    expect(toFunctionTool(tool).function.parameters).toEqual({ type: "object", properties: {} });
  });

  it("drops the $schema dialect marker", () => {
    const tool: Tool = {
      name: "create_post",
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: { title: { type: "string" } },
      },
    };

    expect(toFunctionTool(tool).function.parameters).toEqual({ type: "object", properties: { title: { type: "string" } } });
  });

  it("does not pass annotations to the model", () => {
    const tool: Tool = {
      name: "delete_post",
      description: "Delete a post.",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: false, destructiveHint: true },
    };

    expect(JSON.stringify(toFunctionTool(tool))).not.toContain("destructiveHint");
  });

  it("falls back to the title, then to an empty description", () => {
    expect(toFunctionTool({ name: "a", title: "Tool A", inputSchema: { type: "object" } }).function.description).toBe(
      "Tool A",
    );
    expect(toFunctionTool({ name: "b", inputSchema: { type: "object" } }).function.description).toBe("");
  });
});

describe("prefixedToolName", () => {
  it("puts the server name and two underscores in front", () => {
    expect(prefixedToolName("blog", "create_post")).toBe("blog__create_post");
  });

  it("replaces characters Groq does not allow with underscores", () => {
    expect(prefixedToolName("notion", "notion-search.v2 beta")).toBe("notion__notion-search_v2_beta");
  });

  it("cuts names to Groq's 64-character limit, the same way every time", () => {
    const name = prefixedToolName("notion", "a".repeat(100));
    expect(name).toHaveLength(MAX_TOOL_NAME_LENGTH);
    expect(name).toBe(`notion__${"a".repeat(56)}`);
    expect(prefixedToolName("notion", "a".repeat(100))).toBe(name);
  });
});

describe("toFunctionTool with a prefixed name", () => {
  it("uses the given name instead of the server's", () => {
    expect(toFunctionTool({ name: "list_posts", inputSchema: { type: "object" } }, "blog__list_posts").function.name).toBe(
      "blog__list_posts",
    );
  });
});

describe("definitionSize", () => {
  it("counts the characters of the JSON sent to the model and estimates tokens as chars/4", () => {
    const tools = [toFunctionTool({ name: "a", description: "Tool A", inputSchema: { type: "object" } })];
    const chars = JSON.stringify(tools).length;
    expect(definitionSize(tools)).toEqual({ chars, approxTokens: Math.ceil(chars / 4) });
    expect(definitionSize([])).toEqual({ chars: 0, approxTokens: 0 });
  });
});

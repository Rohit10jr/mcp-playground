import type { Tool } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { toFunctionTool } from "../src/tools.ts";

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

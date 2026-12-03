import { createMcpHandler } from "mcp-handler";
import { beforeEach, describe, expect, it } from "vitest";
import { registerPostTools } from "@/lib/mcp/tools";
import type { Post } from "@/lib/posts";
import { MemoryStore } from "@/lib/storage";
import { mcpRequest, type McpHandler } from "./mcp-request";

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };
type ToolDefinition = {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: string; properties: Record<string, { description?: string }>; required?: string[] };
  annotations: Record<string, boolean>;
};

describe("MCP server", () => {
  let store: MemoryStore;
  let handler: McpHandler;

  beforeEach(() => {
    store = new MemoryStore();
    handler = createMcpHandler((server) => registerPostTools(server, store), {
      serverInfo: { name: "blog", version: "0.1.0" },
    });
  });

  async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const response = await mcpRequest(handler, "tools/call", { name, arguments: args });
    expect(response.error).toBeUndefined();
    return response.result as ToolResult;
  }

  function parseJson<T>(result: ToolResult): T {
    expect(result.isError).toBeUndefined();
    return JSON.parse(result.content[0].text) as T;
  }

  it("lists the six tools with input schemas and annotations", async () => {
    const response = await mcpRequest(handler, "tools/list");
    const tools = (response.result?.tools ?? []) as ToolDefinition[];
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_post",
      "delete_post",
      "get_post",
      "list_posts",
      "search_posts",
      "update_post",
    ]);
    for (const tool of tools) {
      expect(tool.title).toBeTruthy();
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema.type).toBe("object");
      for (const property of Object.values(tool.inputSchema.properties)) {
        expect(property.description).toBeTruthy();
      }
    }
    expect(byName.create_post.inputSchema.required).toEqual(["title", "content"]);
    expect(Object.keys(byName.update_post.inputSchema.properties)).toEqual(["id", "title", "content", "tags"]);
    expect(byName.update_post.inputSchema.required).toEqual(["id"]);

    const readOnly = { readOnlyHint: true, openWorldHint: false };
    expect(byName.list_posts.annotations).toEqual(readOnly);
    expect(byName.search_posts.annotations).toEqual(readOnly);
    expect(byName.get_post.annotations).toEqual(readOnly);
    expect(byName.create_post.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
    expect(byName.update_post.annotations).toEqual(destructive);
    expect(byName.delete_post.annotations).toEqual(destructive);
  });

  it("creates, lists, gets, searches, updates and deletes a post", async () => {
    const created = parseJson<Post>(
      await callTool("create_post", { title: "Hello MCP", content: "# Hi", tags: ["mcp"] }),
    );
    expect(created).toMatchObject({ title: "Hello MCP", content: "# Hi", tags: ["mcp"] });
    expect(await store.readAll()).toEqual([created]);

    const summaries = parseJson<Record<string, unknown>[]>(await callTool("list_posts"));
    expect(summaries).toEqual([
      {
        id: created.id,
        title: "Hello MCP",
        tags: ["mcp"],
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
      },
    ]);

    expect(parseJson<Post>(await callTool("get_post", { id: created.id }))).toEqual(created);

    const hits = parseJson<{ id: string }[]>(await callTool("search_posts", { query: "hello" }));
    expect(hits.map((hit) => hit.id)).toEqual([created.id]);
    expect(hits[0]).not.toHaveProperty("content");
    expect(parseJson<unknown[]>(await callTool("search_posts", { query: "nothing" }))).toEqual([]);

    const updated = parseJson<Post>(await callTool("update_post", { id: created.id, title: "Renamed" }));
    expect(updated).toMatchObject({ id: created.id, title: "Renamed", content: "# Hi", tags: ["mcp"] });

    expect(parseJson(await callTool("delete_post", { id: created.id }))).toEqual({
      deleted: true,
      id: created.id,
    });
    expect(await store.readAll()).toEqual([]);
  });

  it("returns a tool error result for an unknown id", async () => {
    const result = await callTool("get_post", { id: MISSING_ID });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(`Post ${MISSING_ID} not found`);
  });

  it("returns a tool error result for input the tool schema rejects", async () => {
    const result = await callTool("create_post", { title: "", content: "x" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Title must not be empty");
    expect(await store.readAll()).toEqual([]);
  });

  it("returns a tool error result for input the core rejects", async () => {
    const post = parseJson<Post>(await callTool("create_post", { title: "Hello", content: "x" }));

    const result = await callTool("update_post", { id: post.id });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Provide at least one of title, content or tags");
  });
});

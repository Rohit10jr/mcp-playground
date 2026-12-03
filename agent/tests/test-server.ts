import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { ServerConfig } from "../src/config.ts";
import type { CreateTransport } from "../src/mcp.ts";

export type Post = { id: string; title: string };

// A small posts server shaped like the blog's (same tool names and
// annotations), kept in memory so each test starts from known data.
export function createPostsServer(posts: Post[], name = "blog"): McpServer {
  const server = new McpServer({ name, version: "1.0.0" });
  const idInput = fromJsonSchema<{ id: string }>({
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  });

  server.registerTool(
    "list_posts",
    { description: "List every post.", annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: "text", text: JSON.stringify(posts) }] }),
  );

  server.registerTool(
    "delete_post",
    {
      description: "Delete a post by id.",
      inputSchema: idInput,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => {
      const index = posts.findIndex((post) => post.id === id);
      if (index === -1) {
        return { content: [{ type: "text", text: `Post not found: ${id}` }], isError: true };
      }
      posts.splice(index, 1);
      return { content: [{ type: "text", text: JSON.stringify({ deleted: true, id }) }] };
    },
  );

  return server;
}

// Serves MCP servers in-process, the way the SDK's testing guide shows: the
// handler's `fetch` replaces the network, so a real Client talks to a real
// createMcpHandler over Streamable HTTP without opening a port.
export function inProcessServers(factories: Record<string, () => McpServer>): {
  configs: ServerConfig[];
  createTransport: CreateTransport;
} {
  const handlers = new Map(Object.entries(factories).map(([name, factory]) => [name, createMcpHandler(factory)]));
  return {
    configs: [...handlers.keys()].map((name) => ({ name, url: `http://${name}.test/mcp`, auth: "none" as const })),
    createTransport: (server) => {
      const handler = handlers.get(server.name)!;
      return new StreamableHTTPClientTransport(new URL(server.url), {
        fetch: (url, init) => handler.fetch(new Request(url, init)),
      });
    },
  };
}

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  createMcpHandler,
  fromJsonSchema,
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import type { ServerConfig } from "../src/config.ts";
import type { CreateTransport } from "../src/mcp.ts";

export type Post = { id: string; title: string };

// A small posts server shaped like the blog's (same tool names and
// annotations, the same resource template and prompt), kept in memory so each
// test starts from known data. `toolsOnly` leaves out the resource and the
// prompt, like a server that only has tools.
export function createPostsServer(posts: Post[], name = "blog", { toolsOnly = false } = {}): McpServer {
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

  if (!toolsOnly) {
    addResourceAndPrompt(server, posts);
  }
  return server;
}

function addResourceAndPrompt(server: McpServer, posts: Post[]): void {
  server.registerResource(
    "post",
    new ResourceTemplate("blog://posts/{id}", {
      list: async () => ({
        resources: posts.map(({ id, title }) => ({
          uri: `blog://posts/${id}`,
          name: title,
          title,
          mimeType: "text/markdown",
        })),
      }),
    }),
    { title: "Blog post", description: "One post as Markdown.", mimeType: "text/markdown" },
    async (uri, { id }) => {
      const post = posts.find((candidate) => candidate.id === id);
      if (!post) {
        throw new ResourceNotFoundError(uri.href, `Post ${String(id)} not found`);
      }
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: `# ${post.title}\n\nAbout ${post.title}.` }] };
    },
  );

  server.registerPrompt(
    "draft_post",
    {
      title: "Draft a blog post",
      description: "Write a post on a topic and save it.",
      argsSchema: fromJsonSchema<{ topic: string; tone?: string }>({
        type: "object",
        properties: {
          topic: { type: "string", description: "What the post is about" },
          tone: { type: "string", description: "How it should sound" },
        },
        required: ["topic"],
      }),
    },
    ({ topic, tone }) => ({
      messages: [
        {
          role: "user",
          content: { type: "text", text: `Draft a post about ${topic}${tone ? ` in a ${tone} tone` : ""}, then save it.` },
        },
      ],
    }),
  );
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

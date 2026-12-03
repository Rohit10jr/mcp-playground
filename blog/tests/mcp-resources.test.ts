import { createMcpHandler } from "mcp-handler";
import { beforeEach, describe, expect, it } from "vitest";
import { registerPostResources } from "@/lib/mcp/resources";
import { createPost } from "@/lib/posts";
import { MemoryStore } from "@/lib/storage";
import { mcpRequest, type McpHandler } from "./mcp-request";

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe("MCP post resources", () => {
  let store: MemoryStore;
  let handler: McpHandler;

  beforeEach(() => {
    store = new MemoryStore();
    handler = createMcpHandler((server) => registerPostResources(server, store), {
      serverInfo: { name: "blog", version: "0.1.0" },
    });
  });

  it("lists every post as a resource", async () => {
    const post = await createPost(store, { title: "Hello MCP", content: "# Hi", tags: ["mcp", "notes"] });
    const untagged = await createPost(store, { title: "Plain", content: "text" });

    const response = await mcpRequest(handler, "resources/list");

    expect(response.error).toBeUndefined();
    const resources = response.result?.resources as Record<string, unknown>[];
    expect(resources).toHaveLength(2);
    expect(resources).toContainEqual({
      uri: `blog://posts/${post.id}`,
      name: "Hello MCP",
      title: "Hello MCP",
      description: `Blog post from ${post.createdAt.slice(0, 10)}, tagged mcp, notes`,
      mimeType: "text/markdown",
    });
    expect(resources).toContainEqual({
      uri: `blog://posts/${untagged.id}`,
      name: "Plain",
      title: "Plain",
      description: `Blog post from ${untagged.createdAt.slice(0, 10)}`,
      mimeType: "text/markdown",
    });
  });

  it("lists no resources when there are no posts", async () => {
    const response = await mcpRequest(handler, "resources/list");

    expect(response.result?.resources).toEqual([]);
  });

  it("advertises the URI template", async () => {
    const response = await mcpRequest(handler, "resources/templates/list");

    expect(response.error).toBeUndefined();
    expect(response.result?.resourceTemplates).toEqual([
      {
        name: "post",
        uriTemplate: "blog://posts/{id}",
        title: "Blog post",
        description: "One blog post as Markdown: the title as a heading, a metadata line, then the content.",
        mimeType: "text/markdown",
      },
    ]);
  });

  it("reads one post as Markdown", async () => {
    const post = await createPost(store, { title: "Hello MCP", content: "Written through **MCP**.", tags: ["mcp"] });
    const uri = `blog://posts/${post.id}`;

    const response = await mcpRequest(handler, "resources/read", { uri });

    expect(response.error).toBeUndefined();
    expect(response.result?.contents).toEqual([
      {
        uri,
        mimeType: "text/markdown",
        text: `# Hello MCP\n\nTags: mcp | Created: ${post.createdAt} | Updated: ${post.updatedAt}\n\nWritten through **MCP**.`,
      },
    ]);
  });

  it("writes 'none' for a post without tags", async () => {
    const post = await createPost(store, { title: "Plain", content: "text" });

    const response = await mcpRequest(handler, "resources/read", { uri: `blog://posts/${post.id}` });

    const [content] = response.result?.contents as { text: string }[];
    expect(content.text).toContain("Tags: none |");
  });

  it("answers an unknown id with the resource-not-found protocol error", async () => {
    const uri = `blog://posts/${MISSING_ID}`;

    const response = await mcpRequest(handler, "resources/read", { uri });

    expect(response.result).toBeUndefined();
    expect(response.error).toEqual({ code: -32602, message: `Post ${MISSING_ID} not found`, data: { uri } });
  });

  it("answers a URI outside the template with the same error", async () => {
    const response = await mcpRequest(handler, "resources/read", { uri: "blog://drafts/1" });

    expect(response.error?.code).toBe(-32602);
    expect(response.error).toMatchObject({ data: { uri: "blog://drafts/1" } });
  });
});

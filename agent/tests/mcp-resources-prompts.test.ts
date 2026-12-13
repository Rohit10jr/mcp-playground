import { afterEach, describe, expect, it } from "vitest";
import { CommandError, connectServers, type McpConnections } from "../src/mcp.ts";
import { createPostsServer, inProcessServers } from "./test-server.ts";

let connections: McpConnections | undefined;

afterEach(async () => {
  await connections?.close();
  connections = undefined;
});

async function connect(factories: Parameters<typeof inProcessServers>[0]): Promise<McpConnections> {
  const { configs, createTransport } = inProcessServers(factories);
  connections = await connectServers(configs, { createTransport });
  return connections;
}

const posts = () => [
  { id: "1", title: "Hello" },
  { id: "2", title: "Second" },
];

describe("McpConnections resources", () => {
  it("lists resources and templates per server and marks a server without resources", async () => {
    const mcp = await connect({
      blog: () => createPostsServer(posts()),
      tools: () => createPostsServer([], "tools", { toolsOnly: true }),
    });

    const [blog, tools] = await mcp.listResources();

    expect(blog).toMatchObject({ server: "blog", status: "ok" });
    if (blog.status !== "ok") throw new Error("unreachable");
    expect(blog.items.resources.map(({ uri, name }) => `${uri} ${name}`)).toEqual([
      "blog://posts/1 Hello",
      "blog://posts/2 Second",
    ]);
    expect(blog.items.templates.map(({ uriTemplate }) => uriTemplate)).toEqual(["blog://posts/{id}"]);
    expect(tools).toEqual({ server: "tools", status: "unsupported" });
  });

  it("reads a resource from the server that lists it", async () => {
    const mcp = await connect({
      tools: () => createPostsServer([], "tools", { toolsOnly: true }),
      blog: () => createPostsServer(posts()),
    });

    const { server, result } = await mcp.readResource("blog://posts/2");

    expect(server).toBe("blog");
    expect(result.contents).toEqual([
      { uri: "blog://posts/2", mimeType: "text/markdown", text: "# Second\n\nAbout Second." },
    ]);
  });

  it("explains a URI the server does not have", async () => {
    const mcp = await connect({ blog: () => createPostsServer(posts()) });

    const error = await mcp.readResource("blog://posts/9").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CommandError);
    expect((error as Error).message).toBe('"blog" has no resource blog://posts/9: Post 9 not found');
  });

  it("explains a URI no server offers", async () => {
    const mcp = await connect({ blog: () => createPostsServer(posts()) });

    await expect(mcp.readResource("notion://page/1")).rejects.toThrow(
      "No connected server lists notion://page/1 or a URI template that matches it. Type /resources.",
    );
  });

  it("says so when no server offers resources", async () => {
    const mcp = await connect({ tools: () => createPostsServer([], "tools", { toolsOnly: true }) });

    await expect(mcp.readResource("blog://posts/1")).rejects.toThrow("No connected server offers resources.");
  });
});

describe("McpConnections prompts", () => {
  it("lists prompts under prefixed names and marks a server without prompts", async () => {
    const mcp = await connect({
      blog: () => createPostsServer([]),
      tools: () => createPostsServer([], "tools", { toolsOnly: true }),
    });

    const [blog, tools] = await mcp.listPrompts();

    expect(blog.status).toBe("ok");
    if (blog.status !== "ok") throw new Error("unreachable");
    expect(blog.items.map(({ name, server, prompt }) => `${name} -> ${server}.${prompt.name}`)).toEqual([
      "blog__draft_post -> blog.draft_post",
    ]);
    expect(blog.items[0].prompt.arguments).toEqual([
      { name: "topic", description: "What the post is about", required: true },
      { name: "tone", description: "How it should sound", required: false },
    ]);
    expect(tools).toEqual({ server: "tools", status: "unsupported" });
  });

  it("gets a prompt by its prefixed or, when unambiguous, its own name", async () => {
    const mcp = await connect({ blog: () => createPostsServer([]) });

    const full = await mcp.getPrompt("blog__draft_post", { topic: "MCP", tone: "dry" });
    const bare = await mcp.getPrompt("draft_post", { topic: "MCP" });

    expect(full.prompt.server).toBe("blog");
    expect(full.result.messages).toEqual([
      { role: "user", content: { type: "text", text: "Draft a post about MCP in a dry tone, then save it." } },
    ]);
    expect(bare.result.messages[0].content).toEqual({ type: "text", text: "Draft a post about MCP, then save it." });
  });

  it("asks for the full name when two servers have the prompt", async () => {
    const mcp = await connect({ blog: () => createPostsServer([]), other: () => createPostsServer([], "other") });

    await expect(mcp.getPrompt("draft_post", { topic: "MCP" })).rejects.toThrow(
      'Several servers have a prompt "draft_post": blog__draft_post, other__draft_post. Use the full name.',
    );
    const { prompt } = await mcp.getPrompt("other__draft_post", { topic: "MCP" });
    expect(prompt.server).toBe("other");
  });

  it("reports an unknown prompt and arguments the server rejects", async () => {
    const mcp = await connect({ blog: () => createPostsServer([]) });

    await expect(mcp.getPrompt("blog__nope", {})).rejects.toThrow(
      'No connected server offers a prompt "blog__nope". Type /prompts.',
    );
    const error = await mcp.getPrompt("blog__draft_post", { tone: "dry" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CommandError);
    expect((error as Error).message).toMatch(/^"blog" could not give the prompt blog__draft_post: .*topic/);
  });
});

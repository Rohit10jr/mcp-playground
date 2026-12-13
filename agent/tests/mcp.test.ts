import { StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ServerConfig } from "../src/config.ts";
import {
  connectServers,
  errorMessage,
  filterTools,
  McpConnections,
  nameTools,
  resultText,
  ServerConnectionError,
} from "../src/mcp.ts";
import { createPostsServer, inProcessServers } from "./test-server.ts";

let connections: McpConnections | undefined;

afterEach(async () => {
  await connections?.close();
  connections = undefined;
});

const tool = (name: string): Tool => ({ name, inputSchema: { type: "object" } });

describe("connectServers", () => {
  it("connects, negotiates the 2026-07-28 revision and lists the tools under prefixed names", async () => {
    const { configs, createTransport } = inProcessServers({ blog: () => createPostsServer([]) });
    connections = await connectServers(configs, { createTransport });

    expect(connections.tools.map(({ name, server, tool }) => `${name} -> ${server}.${tool.name}`)).toEqual([
      "blog__list_posts -> blog.list_posts",
      "blog__delete_post -> blog.delete_post",
    ]);
    const { client } = connections.servers[0];
    expect(client.getProtocolEra()).toBe("modern");
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
  });

  it("routes a prefixed tool name to the server that owns the tool", async () => {
    const { configs, createTransport } = inProcessServers({
      blog: () => createPostsServer([{ id: "1", title: "Hello" }]),
    });
    connections = await connectServers(configs, { createTransport });

    expect(connections.find("blog__list_posts")?.server).toBe("blog");
    expect(connections.find("list_posts")).toBeUndefined();
    const result = await connections.callTool("blog__list_posts", {});
    expect(resultText(result)).toBe('[{"id":"1","title":"Hello"}]');
  });

  it("keeps two servers with the same tool name apart and routes each call to its own server", async () => {
    const { configs, createTransport } = inProcessServers({
      blog: () => createPostsServer([{ id: "b1", title: "On the blog" }]),
      other: () => createPostsServer([{ id: "o1", title: "On the other one" }], "other"),
    });
    connections = await connectServers(configs, { createTransport });

    expect(connections.tools.map(({ name }) => name)).toEqual([
      "blog__list_posts",
      "blog__delete_post",
      "other__list_posts",
      "other__delete_post",
    ]);
    expect(resultText(await connections.callTool("blog__list_posts", {}))).toContain("On the blog");
    expect(resultText(await connections.callTool("other__list_posts", {}))).toContain("On the other one");
  });

  it("offers only the tools on the allow-list", async () => {
    const { configs, createTransport } = inProcessServers({ blog: () => createPostsServer([]) });
    connections = await connectServers([{ ...configs[0], allowedTools: ["list_posts"] }], { createTransport });

    expect(connections.tools.map(({ name }) => name)).toEqual(["blog__list_posts"]);
    expect(connections.servers[0].available.map(({ name }) => name)).toEqual(["list_posts", "delete_post"]);
    expect(connections.servers[0].warnings).toEqual([]);
  });

  it("warns about allow-list names the server does not offer and lists the available ones", async () => {
    const { configs, createTransport } = inProcessServers({ blog: () => createPostsServer([]) });
    connections = await connectServers([{ ...configs[0], allowedTools: ["list_posts", "list_post", "search"] }], {
      createTransport,
    });

    expect(connections.tools.map(({ name }) => name)).toEqual(["blog__list_posts"]);
    expect(connections.servers[0].warnings).toEqual([
      'The tool allow-list for "blog" names tools the server does not offer: list_post, search. ' +
        "Available: list_posts, delete_post.",
    ]);
  });

  it("skips a server that is down and carries on with the others", async () => {
    const posts = inProcessServers({ blog: () => createPostsServer([]) });
    const down: ServerConfig = { name: "other", url: "http://other.test/mcp", auth: "none", hint: "Is it running?" };
    connections = await connectServers([down, ...posts.configs], {
      createTransport: (server) =>
        server.name === "other"
          ? new StreamableHTTPClientTransport(new URL(server.url), {
              fetch: async () => {
                throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:3999") });
              },
            })
          : posts.createTransport(server),
    });

    expect(connections.servers.map(({ config }) => config.name)).toEqual(["blog"]);
    expect(connections.failures).toHaveLength(1);
    expect(connections.failures[0].name).toBe("other");
    expect(connections.failures[0].message).toContain('Could not connect to the MCP server "other"');
    expect(connections.failures[0].message).toContain("ECONNREFUSED");
    expect(connections.failures[0].message).toContain("Is it running?");
  });

  it("fails when no server connects, explaining how to fix it", async () => {
    const configs: ServerConfig[] = [{ name: "blog", url: "http://blog.test/mcp", auth: "none", hint: "Is the blog running?" }];
    const error = await connectServers(configs, {
      createTransport: () => {
        throw new Error("connect ECONNREFUSED");
      },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ServerConnectionError);
    expect((error as Error).message).toBe(
      'Could not connect to the MCP server "blog" at http://blog.test/mcp: connect ECONNREFUSED. Is the blog running?',
    );
  });
});

describe("filterTools", () => {
  const config: ServerConfig = { name: "notion", url: "https://notion.test/mcp", auth: "oauth" };

  it("offers every tool without an allow-list", () => {
    expect(filterTools(config, [tool("a"), tool("b")]).offered.map(({ name }) => name)).toEqual(["a", "b"]);
  });

  it("keeps the server's order, not the allow-list's", () => {
    const { offered } = filterTools({ ...config, allowedTools: ["c", "a"] }, [tool("a"), tool("b"), tool("c")]);
    expect(offered.map(({ name }) => name)).toEqual(["a", "c"]);
  });
});

describe("nameTools", () => {
  it("prefixes every tool with its server", () => {
    expect(nameTools("notion", [tool("search"), tool("fetch")]).map(({ name }) => name)).toEqual([
      "notion__search",
      "notion__fetch",
    ]);
  });

  it("refuses two tools that end up with the same name", () => {
    expect(() => nameTools("notion", [tool("get.page"), tool("get_page")])).toThrow(
      'The tools "get.page" and "get_page" of "notion" both become "notion__get_page" for the model.',
    );
  });

  it("refuses two long tools that are equal after cutting to 64 characters", () => {
    const long = "x".repeat(70);
    expect(() => nameTools("notion", [tool(`${long}_a`), tool(`${long}_b`)])).toThrow(ServerConnectionError);
  });
});

describe("resultText", () => {
  it("joins text blocks and names other content types", () => {
    expect(
      resultText({
        content: [
          { type: "text", text: "first" },
          { type: "image", data: "", mimeType: "image/png" },
          { type: "text", text: "second" },
        ],
      }),
    ).toBe("first\n[image content]\nsecond");
  });
});

describe("errorMessage", () => {
  it("adds the causes that say something new", () => {
    const refused = new Error("connect ECONNREFUSED 127.0.0.1:3999");
    const fetchFailed = new TypeError("fetch failed", { cause: refused });
    const probe = new Error("Version negotiation probe failed: fetch failed", { cause: fetchFailed });

    expect(errorMessage(probe)).toBe(
      "Version negotiation probe failed: fetch failed (connect ECONNREFUSED 127.0.0.1:3999)",
    );
  });
});

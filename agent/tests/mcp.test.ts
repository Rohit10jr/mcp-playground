import { afterEach, describe, expect, it } from "vitest";
import { connectServers, errorMessage, McpConnections, resultText, ServerConnectionError } from "../src/mcp.ts";
import { createPostsServer, inProcessServers } from "./test-server.ts";

let connections: McpConnections | undefined;

afterEach(async () => {
  await connections?.close();
  connections = undefined;
});

describe("connectServers", () => {
  it("connects, negotiates the 2026-07-28 revision and lists the tools", async () => {
    const { configs, createTransport } = inProcessServers({ blog: () => createPostsServer([]) });
    connections = await connectServers(configs, createTransport);

    expect(connections.tools.map(({ server, tool }) => `${server}.${tool.name}`)).toEqual([
      "blog.list_posts",
      "blog.delete_post",
    ]);
    const { client } = connections.servers[0];
    expect(client.getProtocolEra()).toBe("modern");
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
  });

  it("routes a tool call to the server that owns the tool", async () => {
    const { configs, createTransport } = inProcessServers({
      blog: () => createPostsServer([{ id: "1", title: "Hello" }]),
    });
    connections = await connectServers(configs, createTransport);

    expect(connections.find("list_posts")?.server).toBe("blog");
    const result = await connections.callTool("list_posts", {});
    expect(resultText(result)).toBe('[{"id":"1","title":"Hello"}]');
  });

  it("rejects two servers that expose the same tool name", async () => {
    const { configs, createTransport } = inProcessServers({
      blog: () => createPostsServer([]),
      other: () => createPostsServer([], "other"),
    });

    await expect(connectServers(configs, createTransport)).rejects.toThrow(
      'Tool name "list_posts" is offered by both "blog" and "other"',
    );
  });

  it("explains how to fix an unreachable server", async () => {
    const configs = [{ name: "blog", url: "http://blog.test/mcp", hint: "Is the blog running?" }];
    const error = await connectServers(configs, () => {
      throw new Error("connect ECONNREFUSED");
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ServerConnectionError);
    expect((error as Error).message).toBe(
      'Could not connect to the MCP server "blog" at http://blog.test/mcp: connect ECONNREFUSED. Is the blog running?',
    );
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

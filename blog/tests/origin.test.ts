import { createMcpHandler } from "mcp-handler";
import { beforeEach, describe, expect, it } from "vitest";
import { registerPostTools } from "@/lib/mcp/tools";
import { allowedHostnames, withOriginCheck } from "@/lib/mcp/origin";
import { MemoryStore } from "@/lib/storage";
import { buildMcpRequest, parseResponse, type McpHandler } from "./mcp-request";

const SERVER_URL = "https://blog.example/api/mcp";

function createPostRequest(headers: Record<string, string> = {}, url = SERVER_URL): Request {
  return buildMcpRequest(
    "tools/call",
    { name: "create_post", arguments: { title: "Hello", content: "x" } },
    headers,
    url,
  );
}

describe("MCP Origin check", () => {
  let store: MemoryStore;
  let allowList: string | undefined;
  let handler: McpHandler;

  beforeEach(() => {
    store = new MemoryStore();
    allowList = undefined;
    const mcp = createMcpHandler((server) => registerPostTools(server, store), {
      serverInfo: { name: "blog", version: "0.1.0" },
    });
    handler = withOriginCheck(mcp, () => allowList);
  });

  async function expectServed(request: Request) {
    const id = ((await request.clone().json()) as { id: number }).id;
    const response = await handler(request);

    expect(response.status).toBe(200);
    const body = await parseResponse(response, id);
    expect(body.error).toBeUndefined();
    expect(body.result?.isError).toBeUndefined();
    expect(await store.readAll()).toHaveLength(1);
  }

  it("serves requests without an Origin header", async () => {
    await expectServed(createPostRequest());
  });

  it("serves requests from the server's own origin", async () => {
    await expectServed(createPostRequest({ Origin: "https://blog.example" }));
  });

  it("serves requests whose origin matches the forwarded public host", async () => {
    const request = createPostRequest(
      { Origin: "https://blog.example", "X-Forwarded-Host": "blog.example", "X-Forwarded-Proto": "https" },
      "http://localhost:3000/api/mcp",
    );

    await expectServed(request);
  });

  it("rejects a foreign origin with 403 and does not run the tool", async () => {
    const response = await handler(createPostRequest({ Origin: "https://evil.example" }));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32000, message: "Invalid Origin: evil.example" },
    });
    expect(await store.readAll()).toEqual([]);
  });

  it("rejects the opaque null origin", async () => {
    const response = await handler(createPostRequest({ Origin: "null" }));

    expect(response.status).toBe(403);
    expect(await store.readAll()).toEqual([]);
  });

  it("serves an origin listed in MCP_ALLOWED_ORIGINS", async () => {
    allowList = "https://other.example, https://tools.example";

    await expectServed(createPostRequest({ Origin: "https://tools.example" }));
  });
});

describe("allowedHostnames", () => {
  it("lists the request's own hostname and the allow-listed ones", () => {
    const request = new Request("http://localhost:3000/api/mcp", {
      headers: { "X-Forwarded-Host": "blog.example" },
    });

    expect(allowedHostnames(request, "https://a.example:8443, b.example,")).toEqual([
      "blog.example",
      "localhost",
      "a.example",
      "b.example",
    ]);
  });
});

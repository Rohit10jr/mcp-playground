import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, type ServerConfig } from "../src/config.ts";
import { describeServers } from "../src/display.ts";
import { connectServers, McpConnections } from "../src/mcp.ts";
import { createOAuthServer, type OAuthServerOptions } from "./oauth-server.ts";

// The blog's MCP server as the agent sees it with MCP_AUTH_ISSUER set: the
// endpoint is /api/mcp, it answers 401 with a resource_metadata challenge,
// and the token must be requested for its canonical URL. Plain http is
// accepted for the token endpoint only on localhost, as with the
// development authorization server. With auth
// off (`behaviour.open`) it answers without a token.
const ORIGIN = "http://blog.localhost:3000";
const BLOG_URL = `${ORIGIN}/api/mcp`;

let tokensDir: string;
let port: number;
let connections: McpConnections | undefined;

beforeEach(async () => {
  tokensDir = join(mkdtempSync(join(tmpdir(), "agent-blog-oauth-")), ".tokens");
  port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
});

afterEach(async () => {
  await connections?.close();
  connections = undefined;
  rmSync(join(tokensDir, ".."), { recursive: true, force: true });
});

function blogServer(options: OAuthServerOptions = {}) {
  return createOAuthServer(ORIGIN, { mcpPath: "/api/mcp", ...options });
}

async function start(server: ReturnType<typeof blogServer>, extra: Partial<ServerConfig> = {}) {
  // The blog entry exactly as loadConfig builds it, pointed at the fake.
  const blog = { ...loadConfig({ BLOG_MCP_URL: BLOG_URL }).servers[0], ...extra };
  const visits: URL[] = [];
  connections = await connectServers([blog], {
    createTransport: (config, authProvider) =>
      new StreamableHTTPClientTransport(new URL(config.url), { ...(authProvider ? { authProvider } : {}), fetch: server.fetch }),
    oauth: {
      tokensDir,
      callbackPort: port,
      timeoutMs: 5000,
      openBrowser: (url) => {
        visits.push(url);
        return server.browser(url);
      },
      log: () => {},
    },
  });
  return { visits };
}

const tokenFile = () => join(tokensDir, "blog.json");

describe("the blog with auth off", () => {
  it("connects without a login and stores nothing", async () => {
    const server = blogServer();
    server.behaviour.open = true;
    const { visits } = await start(server);

    expect(visits).toEqual([]);
    expect(server.seen.registrations).toEqual([]);
    expect(existsSync(tokenFile())).toBe(false);
    expect(connections!.servers[0].loggedIn).toBe(false);
    expect(describeServers(connections!)[0]).not.toContain("OAuth");
  });
});

describe("the blog with auth on", () => {
  it("logs in after the 401, with PKCE S256, state and the canonical resource in every request", async () => {
    const server = blogServer();
    const { visits } = await start(server);

    expect(visits).toHaveLength(1);
    const query = visits[0].searchParams;
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(query.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(query.get("state")).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    // RFC 8707: in the authorization request AND the token request.
    expect(query.get("resource")).toBe(BLOG_URL);
    expect(server.seen.resources).toEqual([BLOG_URL, BLOG_URL]);
    expect(connections!.servers[0].loggedIn).toBe(true);
    expect(describeServers(connections!)[0]).toContain("logged in with OAuth");

    // The refresh request names the resource too.
    await connections!.close();
    server.expireAccessTokens();
    await start(server);
    expect(server.seen.grants).toEqual(["authorization_code", "refresh_token"]);
    expect(server.seen.resources).toEqual([BLOG_URL, BLOG_URL, BLOG_URL]);
  });

  it("finds the metadata through the URL in the 401 challenge, wherever it is", async () => {
    const server = blogServer({ resourceMetadataPath: "/somewhere/else" });
    await start(server);
    expect(connections!.servers[0].loggedIn).toBe(true);
    expect(connections!.tools.map(({ name }) => name)).toEqual(["blog__search", "blog__trash_page"]);
  });

  it("explains the failure when there is neither registration nor a client_id", async () => {
    const server = blogServer({ registration: false });
    const error = await start(server).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('"blog"');
    expect(server.seen.authorizations).toBe(0);
  });
});

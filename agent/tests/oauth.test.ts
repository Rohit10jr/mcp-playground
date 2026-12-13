import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StreamableHTTPClientTransport, type FetchLike } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServerConfig } from "../src/config.ts";
import { connectServers, McpConnections, resultText, type ConnectOptions } from "../src/mcp.ts";
import { loggingFetch, redact, redactBody } from "../src/oauth.ts";
import { deleteAllLogins, type StoredLogin } from "../src/token-store.ts";
import { terminalOAuth } from "../src/oauth-terminal.ts";
import { createOAuthServer } from "./oauth-server.ts";
import { createPostsServer, inProcessServers } from "./test-server.ts";

let tokensDir: string;
let port: number;
let connections: McpConnections | undefined;

beforeEach(async () => {
  tokensDir = join(mkdtempSync(join(tmpdir(), "agent-oauth-")), ".tokens");
  port = await freePort();
});

afterEach(async () => {
  await connections?.close();
  connections = undefined;
  rmSync(join(tokensDir, ".."), { recursive: true, force: true });
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

type FakeServer = ReturnType<typeof createOAuthServer>;

// Connects the agent to the fake server the way main.ts does, with the test
// browser and a temporary tokens directory. Returns what the user would see.
async function start(server: FakeServer, options: { timeoutMs?: number; browser?: boolean; fetch?: FetchLike } = {}) {
  const visits: URL[] = [];
  const logs: string[] = [];
  const config: ServerConfig = { name: "notion", url: server.url, auth: "oauth" };
  const connectOptions: ConnectOptions = {
    createTransport: (serverConfig, authProvider) =>
      new StreamableHTTPClientTransport(new URL(serverConfig.url), {
        ...(authProvider ? { authProvider } : {}),
        fetch: options.fetch ?? server.fetch,
      }),
    oauth: terminalOAuth({
      tokensDir,
      callbackPort: port,
      timeoutMs: options.timeoutMs ?? 5000,
      openBrowser: (url) => {
        visits.push(url);
        return options.browser === false ? undefined : server.browser(url);
      },
      log: (line) => logs.push(line),
    }),
  };
  connections = await connectServers([config], connectOptions);
  return { visits, logs };
}

async function startFails(server: FakeServer, options: { timeoutMs?: number; browser?: boolean } = {}) {
  const error = await start(server, options).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
}

const tokenFile = () => join(tokensDir, "notion.json");
const stored = () => JSON.parse(readFileSync(tokenFile(), "utf8")) as StoredLogin;

describe("OAuth login", () => {
  it("logs in through the browser the first time, then lists and calls the tools", async () => {
    const server = createOAuthServer();
    const { visits, logs } = await start(server);

    // Registered once as a public client with a loopback redirect URI.
    expect(server.seen.registrations).toHaveLength(1);
    expect(server.seen.registrations[0]).toMatchObject({
      client_name: "mcp-playground agent",
      redirect_uris: [`http://127.0.0.1:${port}/callback`],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    });
    // One browser visit, with PKCE, state and the resource indicator.
    expect(visits).toHaveLength(1);
    const query = visits[0].searchParams;
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(query.get("code_challenge")).toBeTruthy();
    expect(query.get("state")).toBeTruthy();
    expect(query.get("resource")).toBe(server.url);
    expect(logs).toContain(`  ${visits[0].href}`);
    expect(server.seen.grants).toEqual(["authorization_code"]);
    expect(server.seen.resources).toEqual([server.url, server.url]);

    expect(connections!.tools.map(({ name }) => name)).toEqual(["notion__search", "notion__trash_page"]);
    const result = await connections!.callTool("notion__trash_page", { id: "pg1" });
    expect(resultText(result)).toBe("Trashed pg1");
  });

  it("reuses the stored tokens on the next start without the browser", async () => {
    const server = createOAuthServer();
    await start(server);
    await connections!.close();

    const { visits } = await start(server);
    expect(visits).toEqual([]);
    expect(server.seen.registrations).toHaveLength(1);
    expect(server.seen.grants).toEqual(["authorization_code"]);
    expect(connections!.tools).toHaveLength(2);
  });

  it("uses the refresh token when the access token has expired", async () => {
    const server = createOAuthServer();
    await start(server);
    await connections!.close();
    const before = stored().tokens!;
    server.expireAccessTokens();

    const { visits } = await start(server);
    expect(visits).toEqual([]);
    expect(server.seen.grants).toEqual(["authorization_code", "refresh_token"]);
    expect(stored().tokens!.access_token).not.toBe(before.access_token);
    expect(connections!.tools).toHaveLength(2);
  });

  it("logs in again when the refresh token is rejected", async () => {
    const server = createOAuthServer();
    await start(server);
    await connections!.close();
    server.expireAccessTokens();
    server.behaviour.rejectRefresh = true;

    const { visits } = await start(server);
    expect(visits).toHaveLength(1);
    expect(server.seen.grants).toEqual(["authorization_code", "refresh_token", "authorization_code"]);
    expect(connections!.tools).toHaveLength(2);
  });

  it("refuses a callback with the wrong state and stores no tokens", async () => {
    const server = createOAuthServer();
    server.behaviour.wrongState = true;

    const message = await startFails(server);
    expect(message).toContain('Could not log in to "notion"');
    expect(message).toContain("different `state`");
    expect(server.seen.grants).toEqual([]);
    expect(stored().tokens).toBeUndefined();
  });

  it("reports access_denied clearly", async () => {
    const server = createOAuthServer();
    server.behaviour.denyAccess = true;

    const message = await startFails(server);
    expect(message).toBe(
      'Could not log in to "notion": Access was denied in the browser (access_denied), so the agent is not logged in to "notion".',
    );
    expect(stored().tokens).toBeUndefined();
  });

  it("gives up after the timeout when the browser never comes back", async () => {
    const server = createOAuthServer();

    const message = await startFails(server, { timeoutMs: 100, browser: false });
    expect(message).toContain("No answer from the browser within");
    // The registration is kept for next time; there are no tokens.
    expect(stored().clientInformation?.client_id).toMatch(/^client-/);
    expect(stored().tokens).toBeUndefined();
  });

  it("stores the login in <tokensDir>/<server>.json, readable only by the user", async () => {
    const server = createOAuthServer();
    await start(server);

    expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
    expect(statSync(tokensDir).mode & 0o777).toBe(0o700);
    expect(stored()).toMatchObject({
      serverUrl: server.url,
      clientInformation: { client_id: expect.stringMatching(/^client-/), issuer: "https://notion.test" },
      tokens: { access_token: expect.stringMatching(/^at-/), refresh_token: expect.stringMatching(/^rt-/) },
    });
  });

  it("forgets the login on logout", async () => {
    const server = createOAuthServer();
    await start(server);
    await connections!.close();

    expect(deleteAllLogins(tokensDir)).toEqual([tokenFile()]);
    const { visits } = await start(server);
    expect(visits).toHaveLength(1);
    expect(server.seen.registrations).toHaveLength(2);
  });

  it("carries on with the other servers when a login does not finish", async () => {
    const server = createOAuthServer();
    const blog = inProcessServers({ blog: () => createPostsServer([]) });
    connections = await connectServers([...blog.configs, { name: "notion", url: server.url, auth: "oauth" }], {
      createTransport: (config, authProvider) =>
        config.name === "blog"
          ? blog.createTransport(config)
          : new StreamableHTTPClientTransport(new URL(config.url), { authProvider, fetch: server.fetch }),
      oauth: terminalOAuth({ tokensDir, callbackPort: port, timeoutMs: 100, openBrowser: () => {}, log: () => {} }),
    });

    expect(connections.servers.map(({ config }) => config.name)).toEqual(["blog"]);
    expect(connections.failures.map(({ name }) => name)).toEqual(["notion"]);
    expect(connections.failures[0].message).toContain("No answer from the browser");
  });
});

describe("redaction", () => {
  it("hides secret fields at any depth", () => {
    expect(
      redact({
        access_token: "at-1",
        token_type: "Bearer",
        nested: [{ refresh_token: "rt-1", client_secret: "s", Authorization: "Bearer at-1", scope: "default" }],
      }),
    ).toEqual({
      access_token: "[redacted]",
      token_type: "Bearer",
      nested: [{ refresh_token: "[redacted]", client_secret: "[redacted]", Authorization: "[redacted]", scope: "default" }],
    });
  });

  it("hides the code and verifier in a token request form", () => {
    expect(redactBody("grant_type=authorization_code&code=abc&code_verifier=xyz&client_id=c1")).toBe(
      "grant_type=authorization_code&code=[redacted]&code_verifier=[redacted]&client_id=c1",
    );
  });

  it("never prints a token, code or verifier in verbose HTTP logging during a full login and refresh", async () => {
    const server = createOAuthServer();
    const lines: string[] = [];
    const fetch = loggingFetch(server.fetch, (line) => lines.push(line));
    await start(server, { fetch });
    await connections!.close();
    server.expireAccessTokens();
    await start(server, { fetch });
    await connections!.callTool("notion__search", {});

    const output = lines.join("\n");
    expect(output).toContain("--- HTTP POST https://notion.test/token ---");
    expect(output).toContain("code_verifier=[redacted]");
    expect(output).toContain('"access_token": "[redacted]"');
    expect(output).toContain("authorization: Bearer [redacted]");
    expect(server.seen.issued.length).toBeGreaterThanOrEqual(5);
    for (const secret of server.seen.issued) {
      expect(output).not.toContain(secret);
    }
  });
});

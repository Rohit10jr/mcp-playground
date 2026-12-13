import { StreamableHTTPClientTransport, type OAuthClientProvider } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ServerConfig } from "../src/config.ts";
import { MemoryLoginStore, type StoredLogin } from "../src/login-store.ts";
import { connectServer, connectServers, finishLogin, type ConnectedServer, type OAuthHandler } from "../src/mcp.ts";
import { LoginRequiredError, McpOAuthProvider, type PendingLogin } from "../src/oauth.ts";
import { createOAuthServer } from "./oauth-server.ts";

// The OAuth login split over separate requests, as a host without a
// long-lived process (the web agent) does it: one request starts the login
// and keeps the pending login, the callback request finishes it, and later
// requests only use what is stored.

const REDIRECT = "https://app.test/api/oauth/callback";
let connected: ConnectedServer | undefined;

afterEach(async () => {
  await connected?.client.close();
  connected = undefined;
});

function handler(server: ReturnType<typeof createOAuthServer>, store: MemoryLoginStore, interactive: boolean, pending?: PendingLogin) {
  let provider: McpOAuthProvider | undefined;
  const oauth: OAuthHandler = {
    provider: () =>
      (provider = new McpOAuthProvider(store, {
        redirectUrl: REDIRECT,
        clientMetadata: { client_name: "test web", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" },
        interactive,
        ...(pending ? { pending } : {}),
      })),
    login: async (config, current, _transport, authorizationUrl) => {
      throw new LoginRequiredError(config.name, authorizationUrl, current.pendingLogin());
    },
  };
  return {
    oauth,
    createTransport: (config: ServerConfig, authProvider?: OAuthClientProvider) =>
      new StreamableHTTPClientTransport(new URL(config.url), { ...(authProvider ? { authProvider } : {}), fetch: server.fetch }),
    provider: () => provider!,
  };
}

async function connectFails(server: ReturnType<typeof createOAuthServer>, store: MemoryLoginStore, interactive: boolean) {
  const { oauth, createTransport } = handler(server, store, interactive);
  const config: ServerConfig = { name: "notion", url: server.url, auth: "oauth" };
  return connectServer(config, { oauth, createTransport }).catch((error: unknown) => error);
}

// The browser: authorization URL -> redirect back to the app with code,
// state and iss.
async function browse(server: ReturnType<typeof createOAuthServer>, url: URL): Promise<URLSearchParams> {
  const response = await server.fetch(url);
  return new URL(response.headers.get("location")!).searchParams;
}

describe("a login split over several requests", () => {
  it("does not register a client when it may not start a login", async () => {
    const server = createOAuthServer();
    const store = new MemoryLoginStore(server.url);

    const error = await connectFails(server, store, false);
    expect(error).toBeInstanceOf(LoginRequiredError);
    expect((error as LoginRequiredError).authorizationUrl).toBeUndefined();
    expect(server.seen.registrations).toEqual([]);
    expect(store.changed).toBe(false);
  });

  it("reports loginRequired in connectServers' failures", async () => {
    const server = createOAuthServer();
    const { oauth, createTransport } = handler(server, new MemoryLoginStore(server.url), false);
    const error = await connectServers([{ name: "notion", url: server.url, auth: "oauth" }], { oauth, createTransport }).catch(
      (caught: unknown) => caught,
    );
    expect((error as Error).message).toContain('"notion" needs you to log in.');
  });

  it("starts the login in one request, finishes it in another, then connects with the stored tokens", async () => {
    const server = createOAuthServer();
    const store = new MemoryLoginStore(server.url);

    // Request 1: "Connect". Registers, builds the authorization URL and hands
    // back what the callback will need.
    const started = (await connectFails(server, store, true)) as LoginRequiredError;
    expect(started).toBeInstanceOf(LoginRequiredError);
    expect(server.seen.registrations).toHaveLength(1);
    expect(server.seen.registrations[0]).toMatchObject({ redirect_uris: [REDIRECT] });
    const url = started.authorizationUrl!;
    const pending = started.pending!;
    expect(url.searchParams.get("state")).toBe(pending.state);
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("resource")).toBe(server.url);
    expect(pending.discovery?.authorizationServerUrl).toBeTruthy();
    // The pending login survives a JSON round trip (the web agent keeps it
    // in a cookie).
    const carried = JSON.parse(JSON.stringify(pending)) as PendingLogin;
    const login = JSON.parse(JSON.stringify(store.snapshot())) as StoredLogin;

    // Request 2: the callback, with a fresh store read from the "cookie".
    const params = await browse(server, url);
    const callbackStore = new MemoryLoginStore(server.url, login);
    const callback = handler(server, callbackStore, true, carried);
    const transport = callback.createTransport({ name: "notion", url: server.url, auth: "oauth" }, callback.oauth.provider({
      name: "notion",
      url: server.url,
      auth: "oauth",
    }));
    expect(params.get("state")).toBe(callback.provider().expectedState);
    await transport.finishAuth(params);
    expect(callbackStore.snapshot()?.tokens?.access_token).toMatch(/^at-/);

    // Request 3: a chat request, which may not start logins, just works.
    const chatStore = new MemoryLoginStore(server.url, JSON.parse(JSON.stringify(callbackStore.snapshot())) as StoredLogin);
    const chat = handler(server, chatStore, false);
    connected = await connectServer({ name: "notion", url: server.url, auth: "oauth" }, chat);
    expect(connected.tools.map(({ name }) => name)).toEqual(["notion__search", "notion__trash_page"]);
    expect(connected.loggedIn).toBe(true);
    expect(chatStore.changed).toBe(false);
    expect(server.seen.registrations).toHaveLength(1);
  });

  it("refreshes an expired access token without a person and marks the login as changed", async () => {
    const server = createOAuthServer();
    const store = new MemoryLoginStore(server.url);
    const started = (await connectFails(server, store, true)) as LoginRequiredError;
    const callback = handler(server, store, true, started.pending);
    const config: ServerConfig = { name: "notion", url: server.url, auth: "oauth" };
    await finishLogin(config, callback.oauth.provider(config), await browse(server, started.authorizationUrl!), callback.createTransport);
    const before = store.snapshot()!.tokens!.access_token;
    server.expireAccessTokens();

    const chatStore = new MemoryLoginStore(server.url, store.snapshot());
    connected = await connectServer(config, handler(server, chatStore, false));
    expect(server.seen.grants).toEqual(["authorization_code", "refresh_token"]);
    expect(chatStore.changed).toBe(true);
    expect(chatStore.snapshot()!.tokens!.access_token).not.toBe(before);
  });

  it("needs a login again when the refresh token is rejected, and forgets the tokens", async () => {
    const server = createOAuthServer();
    const store = new MemoryLoginStore(server.url);
    const started = (await connectFails(server, store, true)) as LoginRequiredError;
    const config: ServerConfig = { name: "notion", url: server.url, auth: "oauth" };
    const callback = handler(server, store, true, started.pending);
    await finishLogin(config, callback.oauth.provider(config), await browse(server, started.authorizationUrl!), callback.createTransport);
    server.expireAccessTokens();
    server.behaviour.rejectRefresh = true;

    const chatStore = new MemoryLoginStore(server.url, store.snapshot());
    const error = await connectServer(config, handler(server, chatStore, false)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LoginRequiredError);
    expect(chatStore.snapshot()?.tokens).toBeUndefined();
    expect(chatStore.snapshot()?.clientInformation?.client_id).toMatch(/^client-/);
  });
});

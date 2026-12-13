import { afterEach, describe, expect, it } from "vitest";
import { httpTransports, type CreateTransport } from "../../agent/src/mcp.ts";
import { createOAuthServer } from "../../agent/tests/oauth-server.ts";
import { createPostsServer, inProcessServers } from "../../agent/tests/test-server.ts";
import { openConnections, storeCookies } from "@/lib/connections";
import { readLogin, readPending } from "@/lib/oauth-cookies";
import { disconnect, finishCallback, startLogin } from "@/lib/oauth-flow";
import { readSettings, type Settings } from "@/lib/settings";
import { jar, ORIGIN, PASSWORD, SECRET } from "./helpers";

// The OAuth login of the web agent, against the same fake authorization
// server the terminal agent's tests use (in-process, no network): start,
// the browser at the authorization server, the callback, and later requests.

type Fake = ReturnType<typeof createOAuthServer>;
const BLOG_URL = "http://blog.test/api/mcp";
let fake: Fake;

function setup(extra: Record<string, string> = {}): { settings: Settings; createTransport: CreateTransport } {
  fake = createOAuthServer();
  const result = readSettings({
    WEB_AGENT_PASSWORD: PASSWORD,
    SESSION_SECRET: SECRET,
    BLOG_MCP_URL: BLOG_URL,
    NOTION_MCP_URL: fake.url,
    ...extra,
  });
  if (!result.ok) {
    throw new Error(result.problems.join(" "));
  }
  // The blog without auth, in-process; Notion is the fake OAuth server.
  const blog = inProcessServers({ blog: () => createPostsServer([{ id: "p1", title: "First" }]) });
  const toNotion = httpTransports(fake.fetch);
  return {
    settings: result.settings,
    createTransport: (config, provider) => (config.name === "blog" ? blog.createTransport(config) : toNotion(config, provider)),
  };
}

// The browser at the authorization server: the person allows access and is
// sent back to the redirect URI.
async function authorize(url: string): Promise<URLSearchParams> {
  const response = await fake.fetch(url);
  const location = new URL(response.headers.get("location")!);
  expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/api/oauth/callback`);
  return location.searchParams;
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function statuses(settings: Settings, cookies: Map<string, string>, createTransport: CreateTransport) {
  const opened = await openConnections(settings, cookies, ORIGIN, createTransport);
  closers.push(async () => opened.mcp?.close());
  return opened;
}

async function logIn(settings: Settings, createTransport: CreateTransport) {
  const started = await startLogin(settings, "notion", new Map(), ORIGIN, createTransport);
  if (started.type !== "redirect") {
    throw new Error(`expected a redirect, got ${started.type}`);
  }
  const atStart = jar(started.cookies);
  const result = await finishCallback(settings, await authorize(started.url), atStart, ORIGIN, createTransport);
  return { started, result, cookies: jar(result.cookies, atStart) };
}

describe("before any login", () => {
  it("shows Notion as needing a login, without registering a client", async () => {
    const { settings, createTransport } = setup();
    const { statuses: list, stores } = await statuses(settings, new Map(), createTransport);
    expect(list.map(({ name, state }) => `${name}:${state}`)).toEqual(["blog:connected", "notion:needs_login"]);
    expect(fake.seen.registrations).toEqual([]);
    expect(await storeCookies(stores, new Map(), SECRET, false)).toEqual([]);
  });

  it("reports a server it cannot reach, and one that is not configured", async () => {
    const { settings } = setup();
    const failing: CreateTransport = httpTransports(async () => {
      throw new TypeError("fetch failed");
    });
    const result = readSettings({ WEB_AGENT_PASSWORD: PASSWORD, SESSION_SECRET: SECRET, BLOG_MCP_URL: BLOG_URL });
    const only = result.ok ? result.settings : settings;
    const { statuses: list } = await statuses(only, new Map(), failing);
    expect(list[0]).toMatchObject({ name: "blog", state: "unreachable", message: expect.stringContaining("fetch failed") });
    expect(list[1]).toEqual({ name: "notion", state: "not_configured", variable: "NOTION_MCP_URL" });
  });
});

describe("startLogin", () => {
  it("registers with the app's redirect URI and answers with the authorization URL", async () => {
    const { settings, createTransport } = setup();
    const started = await startLogin(settings, "notion", new Map(), ORIGIN, createTransport);
    expect(started.type).toBe("redirect");
    if (started.type !== "redirect") {
      return;
    }
    expect(fake.seen.registrations[0]).toMatchObject({
      client_name: "mcp-playground web agent",
      redirect_uris: [`${ORIGIN}/api/oauth/callback`],
      token_endpoint_auth_method: "none",
    });
    const url = new URL(started.url);
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/oauth/callback`);
    expect(url.searchParams.get("resource")).toBe(fake.url);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");

    const cookies = jar(started.cookies);
    expect([...cookies.keys()].sort()).toEqual(["wa_login_notion.0", "wa_pending_notion.0"]);
    const pending = await readPending(cookies, "notion", fake.url, SECRET);
    expect(pending?.state).toBe(url.searchParams.get("state"));
    expect((await readLogin(cookies, "notion", fake.url, SECRET))?.clientInformation?.client_id).toMatch(/^client-/);
  });

  it("refuses a server that is not configured", async () => {
    const { settings, createTransport } = setup();
    expect(await startLogin(settings, "github", new Map(), ORIGIN, createTransport)).toEqual({
      type: "error",
      status: 404,
      message: '"github" is not a configured MCP server.',
    });
  });

  it("says so when the server needs no login", async () => {
    const { settings, createTransport } = setup();
    expect(await startLogin(settings, "blog", new Map(), ORIGIN, createTransport)).toEqual({ type: "connected", cookies: [] });
  });

  it("uses a pre-registered client_id instead of registering", async () => {
    const { settings, createTransport } = setup({ NOTION_OAUTH_CLIENT_ID: "pre-registered" });
    const started = await startLogin(settings, "notion", new Map(), ORIGIN, createTransport);
    expect(fake.seen.registrations).toEqual([]);
    expect(started.type === "redirect" && new URL(started.url).searchParams.get("client_id")).toBe("pre-registered");
  });
});

async function begin(settings: Settings, createTransport: CreateTransport) {
  const started = await startLogin(settings, "notion", new Map(), ORIGIN, createTransport);
  if (started.type !== "redirect") {
    throw new Error(`expected a redirect, got ${started.type}`);
  }
  return started;
}

describe("finishCallback", () => {
  it("exchanges the code and stores the tokens; later requests connect with them", async () => {
    const { settings, createTransport } = setup();
    const { result, cookies } = await logIn(settings, createTransport);
    expect(result).toMatchObject({ server: "notion", outcome: "connected", message: 'Connected to "notion".' });
    // The pending login is gone, the tokens are stored.
    expect(cookies.has("wa_pending_notion.0")).toBe(false);
    expect((await readLogin(cookies, "notion", fake.url, SECRET))?.tokens?.access_token).toMatch(/^at-/);
    expect(fake.seen.grants).toEqual(["authorization_code"]);

    const { statuses: list } = await statuses(settings, cookies, createTransport);
    expect(list[1]).toMatchObject({
      name: "notion",
      state: "connected",
      loggedIn: true,
      tools: [
        { name: "notion__search", confirm: false },
        { name: "notion__trash_page", confirm: true },
      ],
    });
  });

  it("refuses a state that matches no pending login", async () => {
    const { settings, createTransport } = setup();
    const started = await begin(settings, createTransport);
    const params = await authorize(started.url);
    params.set("state", "forged");
    const result = await finishCallback(settings, params, jar(started.cookies), ORIGIN, createTransport);
    expect(result).toMatchObject({ server: undefined, outcome: "failed", cookies: [] });
    expect(result.message).toContain("does not match a login started in this browser");
    expect(fake.seen.grants).toEqual([]);
  });

  it("refuses a callback for a server that is no longer configured", async () => {
    const { settings, createTransport } = setup();
    const started = await begin(settings, createTransport);
    const params = await authorize(started.url);
    const withoutNotion = { ...settings, servers: settings.servers.filter(({ name }) => name !== "notion") };
    const result = await finishCallback(withoutNotion, params, jar(started.cookies), ORIGIN, createTransport);
    expect(result.outcome).toBe("failed");
    expect(fake.seen.grants).toEqual([]);
  });

  it("reports access_denied from the authorization server and clears the pending login", async () => {
    const { settings, createTransport } = setup();
    fake.behaviour.denyAccess = true;
    const started = await begin(settings, createTransport);
    const before = jar(started.cookies);
    const result = await finishCallback(settings, await authorize(started.url), before, ORIGIN, createTransport);
    expect(result).toMatchObject({ server: "notion", outcome: "denied", message: 'Access to "notion" was denied at the authorization server.' });
    expect(jar(result.cookies, before).has("wa_pending_notion.0")).toBe(false);
  });

  it("shows only a known error code, never the error text from the address bar", async () => {
    const { settings, createTransport } = setup();
    const started = await begin(settings, createTransport);
    const state = new URL(started.url).searchParams.get("state")!;
    const params = new URLSearchParams({ state, error: "<script>", error_description: "click evil.example" });
    const result = await finishCallback(settings, params, jar(started.cookies), ORIGIN, createTransport);
    expect(result.message).toBe("The authorization server answered with an error (error).");
  });
});

describe("after the login", () => {
  it("refreshes an expired access token and writes the new tokens back", async () => {
    const { settings, createTransport } = setup();
    const { cookies } = await logIn(settings, createTransport);
    fake.expireAccessTokens();

    const opened = await statuses(settings, cookies, createTransport);
    expect(opened.statuses[1].state).toBe("connected");
    expect(fake.seen.grants).toEqual(["authorization_code", "refresh_token"]);
    const written = await storeCookies(opened.stores, cookies, SECRET, false);
    const after = jar(written, cookies);
    expect((await readLogin(after, "notion", fake.url, SECRET))?.tokens?.access_token).not.toBe(
      (await readLogin(cookies, "notion", fake.url, SECRET))?.tokens?.access_token,
    );
  });

  it("forgets the login on Disconnect", async () => {
    const { settings, createTransport } = setup();
    const { cookies } = await logIn(settings, createTransport);
    const after = jar(disconnect(settings, "notion", cookies)!, cookies);
    expect([...after.keys()]).toEqual([]);
    const { statuses: list } = await statuses(settings, after, createTransport);
    expect(list[1].state).toBe("needs_login");
    expect(disconnect(settings, "github", cookies)).toBeUndefined();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as chat } from "@/app/api/chat/route";
import { GET as connections } from "@/app/api/connections/route";
import { GET as callback } from "@/app/api/oauth/callback/route";
import { POST as disconnect } from "@/app/api/oauth/disconnect/route";
import { POST as save } from "@/app/api/oauth/save/route";
import { POST as start } from "@/app/api/oauth/start/route";
import { sealLogin } from "@/lib/oauth-cookies";
import { ORIGIN, samePost, SECRET, sessionCookieHeader, setCookies, setEnv } from "./helpers";

// Every API route refuses to work without the setup, without a session, or
// (for POST) from another site. No network: these all stop before it.

beforeEach(() => setEnv({ BLOG_MCP_URL: "http://127.0.0.1:1/api/mcp" }));
afterEach(() => vi.unstubAllEnvs());

const json = (value: unknown) => JSON.stringify(value);
const posts = [
  ["chat", chat, json({ history: [], message: "hi" })],
  ["oauth/start", start, json({ server: "blog" })],
  ["oauth/disconnect", disconnect, json({ server: "blog" })],
  ["oauth/save", save, json({ server: "blog", login: "x" })],
] as const;

describe("API routes", () => {
  it.each(posts)("POST /api/%s answers 401 without the session cookie", async (path, handler, body) => {
    expect((await handler(samePost(`/api/${path}`, { body }))).status).toBe(401);
  });

  it.each(posts)("POST /api/%s answers 403 from another site", async (path, handler, body) => {
    const request = new Request(`${ORIGIN}/api/${path}`, {
      method: "POST",
      body,
      headers: { cookie: await sessionCookieHeader(), origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    expect((await handler(request)).status).toBe(403);
  });

  it.each(posts)("POST /api/%s answers 503 while the app is not set up", async (path, handler, body) => {
    setEnv({ WEB_AGENT_PASSWORD: undefined });
    const response = await handler(samePost(`/api/${path}`, { body, headers: { cookie: await sessionCookieHeader() } }));
    expect(response.status).toBe(503);
  });

  it("GET /api/connections answers 401 without the session cookie", async () => {
    expect((await connections(new Request(`${ORIGIN}/api/connections`))).status).toBe(401);
  });

  it("GET /api/connections reports an unreachable server", async () => {
    const response = await connections(new Request(`${ORIGIN}/api/connections`, { headers: { cookie: await sessionCookieHeader() } }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.servers[0]).toMatchObject({ name: "blog", state: "unreachable" });
    expect(body.servers[1]).toEqual({ name: "notion", state: "not_configured", variable: "NOTION_MCP_URL" });
    expect(body.groqConfigured).toBe(true);
    expect(JSON.stringify(body)).not.toContain("test-key-not-real");
  });

  it("GET /api/oauth/callback sends a browser without a session to the login page", async () => {
    const response = await callback(new Request(`${ORIGIN}/api/oauth/callback?code=c&state=s`));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
  });

  it("GET /api/oauth/callback with an unknown state goes back to the chat with a message", async () => {
    const response = await callback(
      new Request(`${ORIGIN}/api/oauth/callback?code=c&state=s`, { headers: { cookie: await sessionCookieHeader() } }),
    );
    const location = new URL(response.headers.get("location")!, ORIGIN);
    expect(location.pathname).toBe("/");
    expect(location.searchParams.get("connection")).toBe("failed");
  });

  it("POST /api/oauth/start refuses an unknown server", async () => {
    const response = await start(samePost("/api/oauth/start", { body: json({ server: "github" }), headers: { cookie: await sessionCookieHeader() } }));
    expect(response.status).toBe(404);
  });

  it("POST /api/oauth/disconnect clears the server's cookies", async () => {
    const response = await disconnect(
      samePost("/api/oauth/disconnect", {
        body: json({ server: "blog" }),
        headers: { cookie: `${await sessionCookieHeader()}; wa_login_blog.0=x; wa_pending_blog.0=y` },
      }),
    );
    expect(setCookies(response)).toEqual([
      "wa_login_blog.0=; Path=/api; Max-Age=0; HttpOnly; SameSite=Lax",
      "wa_pending_blog.0=; Path=/api; Max-Age=0; HttpOnly; SameSite=Lax",
    ]);
  });

  it("POST /api/oauth/save stores only a login sealed by this server for this server", async () => {
    const cookie = await sessionCookieHeader();
    const login = { serverUrl: "http://127.0.0.1:1/api/mcp", tokens: { access_token: "at", token_type: "Bearer" } };
    const good = await save(
      samePost("/api/oauth/save", { body: json({ server: "blog", login: await sealLogin("blog", login, SECRET) }), headers: { cookie } }),
    );
    expect(good.status).toBe(200);
    expect(setCookies(good)[0]).toMatch(/^wa_login_blog\.0=/);

    const forged = await save(samePost("/api/oauth/save", { body: json({ server: "blog", login: "not-sealed" }), headers: { cookie } }));
    expect(forged.status).toBe(400);
    const otherServer = await save(
      samePost("/api/oauth/save", { body: json({ server: "blog", login: await sealLogin("notion", login, SECRET) }), headers: { cookie } }),
    );
    expect(otherServer.status).toBe(400);
  });
});

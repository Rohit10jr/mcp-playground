import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/login/route";
import { POST as logout } from "@/app/api/logout/route";
import { ORIGIN, PASSWORD, samePost, sessionCookieHeader, setCookies, setEnv } from "./helpers";

const form = (password: string) => new URLSearchParams({ password });

beforeEach(() => setEnv());
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/login", () => {
  it("sets the session cookie for the right password", async () => {
    const response = await login(samePost("/api/login", { body: form(PASSWORD), headers: { "x-forwarded-for": "10.0.0.1" } }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
    expect(setCookies(response)[0]).toMatch(/^wa_session=ey[^;]+; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax$/);
  });

  it("sends a wrong password back to the form without a cookie", async () => {
    const response = await login(samePost("/api/login", { body: form("nope"), headers: { "x-forwarded-for": "10.0.0.2" } }));
    expect(response.headers.get("location")).toBe("/login?error=wrong");
    expect(setCookies(response)).toEqual([]);
  });

  it("blocks a client after five wrong passwords, even with the right one", async () => {
    const headers = { "x-forwarded-for": "10.0.0.3" };
    for (let i = 0; i < 5; i++) {
      await login(samePost("/api/login", { body: form("nope"), headers }));
    }
    const response = await login(samePost("/api/login", { body: form(PASSWORD), headers }));
    expect(response.headers.get("location")).toMatch(/^\/login\?error=limited&retry=\d+$/);
    expect(response.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(setCookies(response)).toEqual([]);
  });

  it("marks the cookie Secure in production", async () => {
    setEnv({ NODE_ENV: "production" });
    const response = await login(samePost("/api/login", { body: form(PASSWORD), headers: { "x-forwarded-for": "10.0.0.4" } }));
    expect(setCookies(response)[0]).toContain("; Secure;");
  });

  it("refuses a login posted from another site", async () => {
    const request = new Request(`${ORIGIN}/api/login`, {
      method: "POST",
      body: form(PASSWORD),
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    expect((await login(request)).status).toBe(403);
  });

  it("answers 503 while the app is not set up", async () => {
    setEnv({ SESSION_SECRET: undefined });
    const response = await login(samePost("/api/login", { body: form(PASSWORD) }));
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain("SESSION_SECRET is not set.");
  });
});

describe("POST /api/logout", () => {
  it("clears the session cookie and the MCP logins", async () => {
    const cookie = `${await sessionCookieHeader()}; wa_login_notion.0=a; wa_login_notion.1=b; wa_pending_blog.0=c; other=d`;
    const response = await logout(samePost("/api/logout", { headers: { cookie } }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
    expect(setCookies(response)).toEqual([
      "wa_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
      "wa_login_notion.0=; Path=/api; Max-Age=0; HttpOnly; SameSite=Lax",
      "wa_login_notion.1=; Path=/api; Max-Age=0; HttpOnly; SameSite=Lax",
      "wa_pending_blog.0=; Path=/api; Max-Age=0; HttpOnly; SameSite=Lax",
    ]);
  });
});

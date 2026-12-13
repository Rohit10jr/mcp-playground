import { describe, expect, it } from "vitest";
import type { StoredLogin } from "../../agent/src/login-store.ts";
import { clearLogin, readLogin, readPending, unsealLogin, sealLogin, writeLogin, writePending } from "@/lib/oauth-cookies";
import { CHUNK_SIZE, CookieTooLargeError, MAX_CHUNKS, readChunked, seal, unseal, writeChunked } from "@/lib/sealed-cookies";
import { jar } from "./helpers";

const SECRET = "x".repeat(40);
const URL_BLOG = "http://localhost:3000/api/mcp";

const login = (accessToken = "at-1"): StoredLogin => ({
  serverUrl: URL_BLOG,
  clientInformation: { client_id: "dev-123", redirect_uris: ["http://localhost:3001/api/oauth/callback"] },
  tokens: { access_token: accessToken, token_type: "Bearer", refresh_token: "rt-1", expires_in: 300 },
});

describe("sealed values", () => {
  it("round-trip, and the content cannot be read from the value", async () => {
    const value = await seal({ hello: "world-secret" }, SECRET, 60);
    expect(value).not.toContain("world-secret");
    expect(Buffer.from(value, "utf8").toString()).not.toContain(Buffer.from("world-secret").toString("base64url"));
    expect(await unseal(value, SECRET)).toMatchObject({ hello: "world-secret" });
  });

  it("are refused with another secret, when changed, or when expired", async () => {
    const value = await seal({ a: 1 }, SECRET, 60);
    expect(await unseal(value, "y".repeat(40))).toBeUndefined();
    const parts = value.split(".");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA");
    expect(await unseal(parts.join("."), SECRET)).toBeUndefined();
    expect(await unseal(await seal({ a: 1 }, SECRET, -10), SECRET)).toBeUndefined();
    expect(await unseal(undefined, SECRET)).toBeUndefined();
  });
});

describe("chunked cookies", () => {
  it("splits a long value over several cookies and joins it again", () => {
    const value = "v".repeat(CHUNK_SIZE * 2 + 10);
    const headers = writeChunked("big", value, new Map(), { path: "/api" });
    expect(headers).toHaveLength(3);
    expect(headers.every((header) => header.length < 4096)).toBe(true);
    expect(readChunked("big", jar(headers))).toBe(value);
  });

  it("deletes chunks left over from a longer earlier value", () => {
    const before = jar(writeChunked("big", "v".repeat(CHUNK_SIZE * 3), new Map(), {}));
    const headers = writeChunked("big", "short", before, {});
    expect(headers).toEqual([
      "big.0=short; Path=/; HttpOnly; SameSite=Lax",
      "big.1=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
      "big.2=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
    ]);
    expect(readChunked("big", jar(headers, before))).toBe("short");
  });

  it("refuses a value too large for the cookie budget", () => {
    expect(() => writeChunked("big", "v".repeat(CHUNK_SIZE * MAX_CHUNKS + 1), new Map(), {})).toThrow(CookieTooLargeError);
  });
});

describe("login cookie", () => {
  it("stores the login per server, encrypted, for /api only", async () => {
    const headers = await writeLogin(new Map(), "blog", login(), SECRET, true);
    expect(headers[0]).toMatch(/^wa_login_blog\.0=[^;]+; Path=\/api; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    expect(headers.join()).not.toContain("at-1");
    expect(await readLogin(jar(headers), "blog", URL_BLOG, SECRET)).toEqual(login());
  });

  it("survives a large login split over chunks", async () => {
    const big = login("at-" + "z".repeat(6000));
    const headers = await writeLogin(new Map(), "blog", big, SECRET, false);
    expect(headers.length).toBeGreaterThan(1);
    expect(await readLogin(jar(headers), "blog", URL_BLOG, SECRET)).toEqual(big);
  });

  it("is ignored for another server, another URL or another secret", async () => {
    const cookies = jar(await writeLogin(new Map(), "blog", login(), SECRET, false));
    // The blog's cookie copied to the notion name.
    const moved = new Map([["wa_login_notion.0", cookies.get("wa_login_blog.0")!]]);
    expect(await readLogin(moved, "notion", URL_BLOG, SECRET)).toBeUndefined();
    expect(await readLogin(cookies, "blog", "https://other.example/api/mcp", SECRET)).toBeUndefined();
    expect(await readLogin(cookies, "blog", URL_BLOG, "q".repeat(40))).toBeUndefined();
  });

  it("is deleted when there is nothing left to keep", async () => {
    const cookies = jar(await writeLogin(new Map(), "blog", login(), SECRET, false));
    expect(await writeLogin(cookies, "blog", undefined, SECRET, false)).toEqual(clearLogin(cookies, "blog", false));
    expect(jar(clearLogin(cookies, "blog", false), cookies).size).toBe(0);
  });

  it("can be handed over as one sealed value (for a refresh during a streamed answer)", async () => {
    const value = await sealLogin("blog", login("at-2"), SECRET);
    expect(await unsealLogin(value, "blog", URL_BLOG, SECRET)).toEqual(login("at-2"));
    expect(await unsealLogin(value, "notion", URL_BLOG, SECRET)).toBeUndefined();
  });
});

describe("pending login cookie", () => {
  it("keeps the verifier, state and discovery for ten minutes", async () => {
    const pending = {
      state: "st-1",
      codeVerifier: "verifier-1",
      discovery: { authorizationServerUrl: "http://127.0.0.1:9000", authorizationServerMetadata: { issuer: "http://127.0.0.1:9000" } },
    };
    const headers = await writePending(new Map(), "blog", URL_BLOG, pending as never, SECRET, false);
    expect(headers[0]).toMatch(/^wa_pending_blog\.0=[^;]+; Path=\/api; Max-Age=600; HttpOnly; SameSite=Lax$/);
    expect(headers.join()).not.toContain("verifier-1");
    expect(await readPending(jar(headers), "blog", URL_BLOG, SECRET)).toEqual(pending);
    expect(await readPending(jar(headers), "notion", URL_BLOG, SECRET)).toBeUndefined();
  });

  it("is not accepted as a login cookie", async () => {
    const headers = await writePending(new Map(), "blog", URL_BLOG, { state: "s", codeVerifier: "v" }, SECRET, false);
    const renamed = new Map([["wa_login_blog.0", jar(headers).get("wa_pending_blog.0")!]]);
    expect(await readLogin(renamed, "blog", URL_BLOG, SECRET)).toBeUndefined();
  });
});

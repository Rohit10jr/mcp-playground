import { describe, expect, it } from "vitest";
import { loadAuthConfig, parseScopes } from "@/lib/mcp/auth-config";
import { discoverJwksUri, metadataUrls, scopesOf } from "@/lib/mcp/token-verifier";

describe("loadAuthConfig", () => {
  it("is off when MCP_AUTH_ISSUER is unset or blank", () => {
    expect(loadAuthConfig({})).toBeUndefined();
    expect(loadAuthConfig({ MCP_AUTH_ISSUER: "  ", MCP_AUTH_AUDIENCE: "https://x.example" })).toBeUndefined();
  });

  it("reads every setting", () => {
    expect(
      loadAuthConfig({
        MCP_AUTH_ISSUER: "https://auth.example/tenant/",
        MCP_AUTH_AUDIENCE: "https://blog.example/api/mcp",
        MCP_AUTH_JWKS_URL: "https://auth.example/keys",
        MCP_AUTH_REQUIRED_SCOPES: "posts:read,posts:write  posts:read",
      }),
    ).toEqual({
      issuer: "https://auth.example/tenant/",
      audience: "https://blog.example/api/mcp",
      jwksUrl: new URL("https://auth.example/keys"),
      requiredScopes: ["posts:read", "posts:write"],
    });
  });

  it("allows http only for localhost", () => {
    expect(loadAuthConfig({ MCP_AUTH_ISSUER: "http://127.0.0.1:9000" })?.issuer).toBe("http://127.0.0.1:9000");
    expect(loadAuthConfig({ MCP_AUTH_ISSUER: "http://localhost:9000" })?.issuer).toBe("http://localhost:9000");
    expect(() => loadAuthConfig({ MCP_AUTH_ISSUER: "http://auth.example" })).toThrow("must use https");
    expect(() => loadAuthConfig({ MCP_AUTH_ISSUER: "https://auth.example", MCP_AUTH_JWKS_URL: "http://auth.example/k" })).toThrow(
      "MCP_AUTH_JWKS_URL must use https",
    );
  });

  it("rejects values that are not usable URLs", () => {
    expect(() => loadAuthConfig({ MCP_AUTH_ISSUER: "auth.example" })).toThrow("must be an absolute URL");
    expect(() => loadAuthConfig({ MCP_AUTH_ISSUER: "https://auth.example?x=1" })).toThrow("must not contain a query");
    expect(() => loadAuthConfig({ MCP_AUTH_ISSUER: "https://auth.example#x" })).toThrow("must not contain a fragment");
    expect(() => loadAuthConfig({ MCP_AUTH_ISSUER: "https://auth.example", MCP_AUTH_AUDIENCE: "blog" })).toThrow(
      "MCP_AUTH_AUDIENCE must be an absolute URL",
    );
  });
});

describe("parseScopes and scopesOf", () => {
  it("splits on spaces and commas", () => {
    expect(parseScopes(" a, b c,,a ")).toEqual(["a", "b", "c"]);
    expect(parseScopes(undefined)).toEqual([]);
  });

  it("reads `scope` strings and `scp` arrays or strings", () => {
    expect(scopesOf({ scope: "a b" })).toEqual(["a", "b"]);
    expect(scopesOf({ scp: ["a", 1, "b"] })).toEqual(["a", "b"]);
    expect(scopesOf({ scp: "a" })).toEqual(["a"]);
    expect(scopesOf({})).toEqual([]);
  });
});

describe("authorization server metadata discovery", () => {
  it("tries RFC 8414 then OpenID Connect for an issuer without a path", () => {
    expect(metadataUrls("https://auth.example").map(String)).toEqual([
      "https://auth.example/.well-known/oauth-authorization-server",
      "https://auth.example/.well-known/openid-configuration",
    ]);
    expect(metadataUrls("https://auth.example/").map(String)).toHaveLength(2);
  });

  it("inserts the well-known part before the path, then tries OpenID Connect appending", () => {
    expect(metadataUrls("https://auth.example/tenant1/").map(String)).toEqual([
      "https://auth.example/.well-known/oauth-authorization-server/tenant1",
      "https://auth.example/.well-known/openid-configuration/tenant1",
      "https://auth.example/tenant1/.well-known/openid-configuration",
    ]);
  });

  it("falls through to the OpenID document and checks the issuer exactly", async () => {
    const issuer = "https://auth.example/tenant1/";
    const seen: string[] = [];
    const fetch = async (url: string) => {
      seen.push(url);
      return url.endsWith("/tenant1/.well-known/openid-configuration")
        ? Response.json({ issuer, jwks_uri: "https://auth.example/tenant1/keys" })
        : new Response("no", { status: 404 });
    };
    expect((await discoverJwksUri(issuer, fetch)).href).toBe("https://auth.example/tenant1/keys");
    expect(seen).toHaveLength(3);
  });

  it("refuses a document that names another issuer", async () => {
    const fetch = async () => Response.json({ issuer: "https://evil.example", jwks_uri: "https://evil.example/keys" });
    await expect(discoverJwksUri("https://auth.example", fetch)).rejects.toThrow('expected "https://auth.example"');
  });

  it("says which URLs were tried when nothing is found", async () => {
    const fetch = async () => new Response("no", { status: 404 });
    await expect(discoverJwksUri("https://auth.example", fetch)).rejects.toThrow(
      "https://auth.example/.well-known/oauth-authorization-server: HTTP 404",
    );
  });
});

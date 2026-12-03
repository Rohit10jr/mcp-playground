import { base64url, exportSPKI, SignJWT } from "jose";
import { createMcpHandler } from "mcp-handler";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMcpAuth, type McpAuth } from "@/lib/mcp/auth";
import { withOriginCheck } from "@/lib/mcp/origin";
import { registerPostTools } from "@/lib/mcp/tools";
import { MemoryStore } from "@/lib/storage";
import { fakeAuthorizationServer, ISSUER, newKey, RESOURCE, signToken, type SigningKey } from "./auth-fixtures";
import { buildMcpRequest, parseResponse, type McpHandler } from "./mcp-request";

const METADATA_URL = "https://blog.example/.well-known/oauth-protected-resource/api/mcp";

type Setup = { auth: McpAuth; handler: McpHandler; store: MemoryStore; as: ReturnType<typeof fakeAuthorizationServer> };

async function setup(env: Record<string, string>, keys: SigningKey[]): Promise<Setup> {
  const as = fakeAuthorizationServer(keys);
  const auth = createMcpAuth(env, { fetch: as.fetch, jwksCooldownMs: 0, warn: () => {} });
  const store = new MemoryStore();
  const mcp = createMcpHandler((server) => registerPostTools(server, store), { serverInfo: { name: "blog", version: "0.1.0" } });
  // The same order as app/api/mcp/route.ts: Origin check, then auth.
  return { auth, store, as, handler: withOriginCheck(auth.protect(mcp)) };
}

function listTools(token?: string, headers: Record<string, string> = {}): Request {
  return buildMcpRequest("tools/list", {}, { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, RESOURCE);
}

async function expectChallenge(response: Response, status: number, error: string) {
  expect(response.status).toBe(status);
  const header = response.headers.get("www-authenticate") ?? "";
  expect(header).toMatch(/^Bearer /);
  expect(header).toContain(`error="${error}"`);
  expect(header).toContain(`resource_metadata="${METADATA_URL}"`);
  expect(((await response.json()) as { error: string }).error).toBe(error);
  return header;
}

describe("MCP endpoint with OAuth", () => {
  let key: SigningKey;
  let s: Setup;

  beforeEach(async () => {
    key = await newKey("key-1");
    s = await setup({ MCP_AUTH_ISSUER: ISSUER }, [key]);
  });

  it("answers 401 with a WWW-Authenticate challenge when there is no token", async () => {
    const response = await s.handler(listTools());
    const header = await expectChallenge(response, 401, "invalid_token");
    expect(header).not.toContain("scope=");
  });

  it("answers 401 for a token that is not a JWT", async () => {
    await expectChallenge(await s.handler(listTools("garbage")), 401, "invalid_token");
  });

  it("answers 401 for another scheme than Bearer", async () => {
    const response = await s.handler(listTools(undefined, { Authorization: "Basic dXNlcjpwYXNz" }));
    await expectChallenge(response, 401, "invalid_token");
  });

  it("accepts a valid token: tools are listed and called", async () => {
    const token = await signToken(key);
    const listed = await s.handler(listTools(token));
    expect(listed.status).toBe(200);

    const request = buildMcpRequest(
      "tools/call",
      { name: "create_post", arguments: { title: "Hello", content: "x" } },
      { Authorization: `Bearer ${token}` },
      RESOURCE,
    );
    const id = ((await request.clone().json()) as { id: number }).id;
    const body = await parseResponse(await s.handler(request), id);
    expect(body.error).toBeUndefined();
    expect(await s.store.readAll()).toHaveLength(1);
  });

  it("accepts the audience with a trailing slash and in a list of audiences", async () => {
    expect((await s.handler(listTools(await signToken(key, {}, { audience: `${RESOURCE}/` })))).status).toBe(200);
    expect((await s.handler(listTools(await signToken(key, {}, { audience: ["https://other.example", RESOURCE] })))).status).toBe(200);
  });

  it("rejects a token issued for another resource (audience)", async () => {
    const token = await signToken(key, {}, { audience: "https://other.example/api/mcp" });
    const header = await expectChallenge(await s.handler(listTools(token)), 401, "invalid_token");
    expect(header).toContain("audience mismatch");
  });

  it("rejects a token from another issuer", async () => {
    const token = await signToken(key, {}, { issuer: "https://evil.example" });
    const header = await expectChallenge(await s.handler(listTools(token)), 401, "invalid_token");
    expect(header).toContain("expected authorization server");
  });

  it("rejects an expired token", async () => {
    const token = await signToken(key, {}, { expiresIn: Math.floor(Date.now() / 1000) - 120 });
    const header = await expectChallenge(await s.handler(listTools(token)), 401, "invalid_token");
    expect(header).toContain("expired");
  });

  it("rejects a token that is not valid yet", async () => {
    const token = await signToken(key, { nbf: Math.floor(Date.now() / 1000) + 600 });
    await expectChallenge(await s.handler(listTools(token)), 401, "invalid_token");
  });

  it("rejects a token without exp", async () => {
    const token = await new SignJWT({ client_id: "c" })
      .setProtectedHeader({ alg: "ES256", kid: key.kid })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .sign(key.privateKey);
    await expectChallenge(await s.handler(listTools(token)), 401, "invalid_token");
  });

  it("rejects a token signed with a key the authorization server does not publish", async () => {
    const stranger = await newKey("key-1");
    const header = await expectChallenge(await s.handler(listTools(await signToken(stranger))), 401, "invalid_token");
    expect(header).toContain("signature is invalid");
  });

  it("rejects a token whose payload was changed after signing", async () => {
    const [header, , signature] = (await signToken(key)).split(".");
    const forged = base64url.encode(JSON.stringify({ iss: ISSUER, aud: RESOURCE, sub: "admin", exp: 9999999999 }));
    await expectChallenge(await s.handler(listTools(`${header}.${forged}.${signature}`)), 401, "invalid_token");
  });

  it('rejects an unsigned token (alg "none")', async () => {
    const encode = (value: object) => base64url.encode(JSON.stringify(value));
    const now = Math.floor(Date.now() / 1000);
    const token = `${encode({ alg: "none", typ: "JWT" })}.${encode({ iss: ISSUER, aud: RESOURCE, sub: "x", exp: now + 300 })}.`;
    const header = await expectChallenge(await s.handler(listTools(token)), 401, "invalid_token");
    expect(header).toContain("algorithm");
  });

  it("rejects HS256 signed with the public key as the shared secret", async () => {
    const secret = new TextEncoder().encode(await exportSPKI(key.publicKey));
    const token = await new SignJWT({ client_id: "c" })
      .setProtectedHeader({ alg: "HS256", kid: key.kid })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setExpirationTime("5m")
      .sign(secret);
    const header = await expectChallenge(await s.handler(listTools(token)), 401, "invalid_token");
    expect(header).toContain("algorithm");
  });

  it("keeps the Origin check first: a foreign Origin gets 403 even with a valid token", async () => {
    const response = await s.handler(listTools(await signToken(key), { Origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it("gives the verified token to the handler, without the handler seeing other requests", async () => {
    const seen = vi.fn(async (request: Request) => {
      void request;
      return new Response("ok");
    });
    const wrapped = s.auth.protect(seen);
    await wrapped(listTools());
    expect(seen).not.toHaveBeenCalled();

    await wrapped(listTools(await signToken(key, { scope: "posts:read" })));
    const request = seen.mock.calls[0][0] as Request & { auth?: { clientId: string; scopes: string[]; resource?: URL; extra?: { subject?: string } } };
    expect(request.auth).toMatchObject({ clientId: "test-client", scopes: ["posts:read"], extra: { subject: "demo-user" } });
    expect(request.auth?.resource?.href).toBe(RESOURCE);
  });

  it("downloads the keys once and refetches once for an unknown kid (key rotation)", async () => {
    await s.handler(listTools(await signToken(key)));
    await s.handler(listTools(await signToken(key)));
    expect(s.as.jwksDownloads()).toBe(1);

    const next = await newKey("key-2");
    s.as.publish([key, next]);
    expect((await s.handler(listTools(await signToken(next)))).status).toBe(200);
    expect(s.as.jwksDownloads()).toBe(2);
    expect((await s.handler(listTools(await signToken(next)))).status).toBe(200);
    expect(s.as.jwksDownloads()).toBe(2);
  });

  it("asks for fresh metadata and keys, so the Next.js fetch cache cannot hide a rotation", async () => {
    await s.handler(listTools(await signToken(key)));
    expect(s.as.requests).toEqual(["/.well-known/oauth-authorization-server", "/jwks"]);
    expect(s.as.cacheModes).toEqual(["no-store", "no-store"]);
  });

  it("does not refetch the keys for every unknown kid within the cooldown", async () => {
    const as = fakeAuthorizationServer([key]);
    const auth = createMcpAuth({ MCP_AUTH_ISSUER: ISSUER }, { fetch: as.fetch, warn: () => {} });
    const handler = auth.protect(async () => new Response("ok"));
    await handler(listTools(await signToken(key)));
    const stranger = await newKey("unknown");
    for (let i = 0; i < 3; i++) {
      expect((await handler(listTools(await signToken(stranger)))).status).toBe(401);
    }
    expect(as.jwksDownloads()).toBe(1);
  });

  it("answers 500, not 401, when the keys cannot be fetched", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const auth = createMcpAuth({ MCP_AUTH_ISSUER: ISSUER }, { fetch: async () => new Response("down", { status: 503 }), warn: () => {} });
    const token = await signToken(key);
    const response = await auth.protect(async () => new Response("ok"))(listTools(token));
    expect(response.status).toBe(500);
    expect(errors).toHaveBeenCalled();
    expect(errors.mock.calls.flat().join(" ")).not.toContain(token);
    errors.mockRestore();
  });
});

describe("required scopes", () => {
  it("answers 403 insufficient_scope with the scope hint, and accepts scope or scp", async () => {
    const key = await newKey("k");
    const s = await setup({ MCP_AUTH_ISSUER: ISSUER, MCP_AUTH_REQUIRED_SCOPES: "posts:read, posts:write" }, [key]);

    const header = await expectChallenge(await s.handler(listTools(await signToken(key, { scope: "posts:read" }))), 403, "insufficient_scope");
    expect(header).toContain('scope="posts:read posts:write"');

    const missing = await expectChallenge(await s.handler(listTools()), 401, "invalid_token");
    expect(missing).toContain('scope="posts:read posts:write"');

    expect((await s.handler(listTools(await signToken(key, { scope: "posts:read posts:write extra" })))).status).toBe(200);
    expect((await s.handler(listTools(await signToken(key, { scope: undefined, scp: ["posts:write", "posts:read"] })))).status).toBe(200);
  });
});

describe("protected resource metadata", () => {
  const request = (url = METADATA_URL, headers: Record<string, string> = {}) => new Request(url, { headers });

  it("names the resource and the authorization server", async () => {
    const s = await setup({ MCP_AUTH_ISSUER: ISSUER, MCP_AUTH_REQUIRED_SCOPES: "posts:read" }, []);
    const response = s.auth.metadata(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      resource_name: "mcp-playground blog",
      scopes_supported: ["posts:read"],
    });
  });

  it("uses the public host behind a proxy, and MCP_AUTH_AUDIENCE when set", async () => {
    const s = await setup({ MCP_AUTH_ISSUER: ISSUER }, []);
    const proxied = request("http://internal:3000/.well-known/oauth-protected-resource/api/mcp", {
      "x-forwarded-host": "blog.example",
      "x-forwarded-proto": "https",
    });
    const document = (await s.auth.metadata(proxied).json()) as Record<string, unknown>;
    expect(document.resource).toBe(RESOURCE);
    expect(document).not.toHaveProperty("scopes_supported");

    const fixed = await setup({ MCP_AUTH_ISSUER: ISSUER, MCP_AUTH_AUDIENCE: "https://mcp.example/api/mcp" }, []);
    expect(((await fixed.auth.metadata(request()).json()) as Record<string, unknown>).resource).toBe("https://mcp.example/api/mcp");
  });

  it("answers the CORS preflight", async () => {
    const s = await setup({ MCP_AUTH_ISSUER: ISSUER }, []);
    const response = s.auth.metadataOptions(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-methods")).toContain("GET");
  });
});

describe("MCP_AUTH_AUDIENCE", () => {
  it("is the audience tokens must carry and the base of the metadata URL", async () => {
    const key = await newKey("k");
    const audience = "https://mcp.example/api/mcp";
    const s = await setup({ MCP_AUTH_ISSUER: ISSUER, MCP_AUTH_AUDIENCE: audience }, [key]);

    expect((await s.handler(listTools(await signToken(key, {}, { audience })))).status).toBe(200);
    const response = await s.handler(listTools(await signToken(key)));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.example/.well-known/oauth-protected-resource/api/mcp"',
    );
  });
});

describe("auth off", () => {
  it("serves the endpoint without a token and the metadata routes answer 404", async () => {
    const s = await setup({}, []);
    expect(s.auth.enabled).toBe(false);
    expect((await s.handler(listTools())).status).toBe(200);
    expect(s.auth.metadata(new Request(METADATA_URL)).status).toBe(404);
    expect(s.auth.metadataOptions(new Request(METADATA_URL)).status).toBe(404);
  });

  it("warns once, in production only, that the endpoint is open", async () => {
    const warn = vi.fn();
    const open = async () => new Response("ok");
    const production = createMcpAuth({ NODE_ENV: "production" }, { warn }).protect(open);
    await production(listTools());
    await production(listTools());
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("MCP_AUTH_ISSUER is not set");

    const local = vi.fn();
    await createMcpAuth({}, { warn: local }).protect(open)(listTools());
    await createMcpAuth({ VERCEL: "1" }, { warn: local }).protect(open)(listTools());
    expect(local).toHaveBeenCalledTimes(1);
  });
});

describe("misconfiguration", () => {
  it("fails closed with 500 instead of serving the endpoint open", async () => {
    const log = vi.fn();
    const auth = createMcpAuth({ MCP_AUTH_ISSUER: "http://auth.example" }, { warn: log });
    const response = await auth.protect(async () => new Response("ok"))(listTools());
    expect(response.status).toBe(500);
    expect(auth.metadata(new Request(METADATA_URL)).status).toBe(500);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain("must use https");
  });
});

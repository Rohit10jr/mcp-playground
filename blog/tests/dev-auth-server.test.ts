import { createHash, randomBytes } from "node:crypto";
import { createServer as createNetServer } from "node:net";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { createMcpHandler } from "mcp-handler";
import { describe, expect, it } from "vitest";
import {
  createDevAuthServer,
  productionRefusal,
  readSettings,
  startDevAuthServer,
  type DevAuthServer,
} from "@/dev/auth-server.mjs";
import { createMcpAuth } from "@/lib/mcp/auth";
import { registerPostTools } from "@/lib/mcp/tools";
import { MemoryStore } from "@/lib/storage";
import { buildMcpRequest } from "./mcp-request";

const ISSUER = "http://127.0.0.1:9000";
const RESOURCE = "http://localhost:3000/api/mcp";
const REDIRECT = "http://127.0.0.1:8765/callback";

const call = (server: DevAuthServer, path: string, init?: RequestInit) => server.handle(new Request(`${ISSUER}${path}`, init));
const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function registerClient(server: DevAuthServer, metadata: Record<string, unknown> = {}) {
  const response = await call(server, "/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "test agent", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none", ...metadata }),
  });
  return { response, body: (await response.json()) as Record<string, unknown> };
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string | null> = {}) {
  const params: Record<string, string | null> = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-1",
    resource: RESOURCE,
    ...extra,
  };
  const query = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== null));
  return `/authorize?${query}`;
}

// The browser part: open the consent page, press Approve, read where the
// browser is sent back to.
async function approve(server: DevAuthServer, path: string): Promise<URL> {
  const page = await call(server, path);
  expect(page.status).toBe(200);
  const html = await page.text();
  const consent = /name="consent" value="([^"]+)"/.exec(html)?.[1];
  expect(consent).toBeTruthy();
  const answer = await call(server, "/authorize", form({ consent: consent!, decision: "approve" }));
  expect(answer.status).toBe(303);
  return new URL(answer.headers.get("location")!);
}

async function login(server: DevAuthServer) {
  const { body } = await registerClient(server);
  const clientId = body.client_id as string;
  const { verifier, challenge } = pkce();
  const back = await approve(server, authorizeUrl(clientId, challenge));
  const response = await call(
    server,
    "/token",
    form({ grant_type: "authorization_code", client_id: clientId, code: back.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE }),
  );
  return { clientId, response, tokens: (await response.clone().json()) as Record<string, string | number> };
}

describe("development authorization server", () => {
  it("publishes RFC 8414 metadata (also as openid-configuration) and its JWKS", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    const metadata = (await (await call(server, "/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: ISSUER,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
    expect(await (await call(server, "/.well-known/openid-configuration")).json()).toEqual(metadata);
    const jwks = (await (await call(server, "/jwks")).json()) as { keys: Record<string, unknown>[] };
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]).toMatchObject({ kty: "EC", alg: "ES256", use: "sig" });
    expect(jwks.keys[0]).not.toHaveProperty("d");
  });

  it("runs the whole flow and issues a JWT for the requested resource", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER, accessTokenTtlSeconds: 30 });
    const { body } = await registerClient(server);
    const { verifier, challenge } = pkce();
    const back = await approve(server, authorizeUrl(body.client_id as string, challenge, { scope: "blog:mcp" }));
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("state-1");
    expect(back.searchParams.get("iss")).toBe(ISSUER);

    const response = await call(
      server,
      "/token",
      form({ grant_type: "authorization_code", client_id: body.client_id as string, code: back.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const tokens = (await response.json()) as Record<string, string | number>;
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 30, scope: "blog:mcp" });
    expect(tokens.refresh_token).toBeTruthy();

    const claims = decodeJwt(tokens.access_token as string);
    expect(claims).toMatchObject({ iss: ISSUER, aud: RESOURCE, sub: "demo-user", client_id: body.client_id, scope: "blog:mcp" });
    expect(claims.exp! - claims.iat!).toBe(30);
    expect(decodeProtectedHeader(tokens.access_token as string)).toMatchObject({ alg: "ES256", typ: "at+jwt" });
  });

  it("issues tokens the blog accepts, and the blog rejects them for another resource", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    const auth = createMcpAuth({ MCP_AUTH_ISSUER: ISSUER }, { fetch: (url, init) => server.handle(new Request(url, init)), warn: () => {} });
    const mcp = auth.protect(createMcpHandler((s) => registerPostTools(s, new MemoryStore()), { serverInfo: { name: "blog", version: "0" } }));
    const { tokens } = await login(server);
    const bearer = { Authorization: `Bearer ${tokens.access_token}` };

    expect((await mcp(buildMcpRequest("tools/list", {}, bearer, RESOURCE))).status).toBe(200);
    // The same token presented to a server at another address.
    expect((await mcp(buildMcpRequest("tools/list", {}, bearer, "http://other.localhost:3000/api/mcp"))).status).toBe(401);
  });

  it("rotates refresh tokens: each works once", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    const { clientId, tokens } = await login(server);
    const refresh = (token: string) => call(server, "/token", form({ grant_type: "refresh_token", client_id: clientId, refresh_token: token, resource: RESOURCE }));

    const first = await refresh(tokens.refresh_token as string);
    expect(first.status).toBe(200);
    const renewed = (await first.json()) as Record<string, string>;
    expect(renewed.refresh_token).not.toBe(tokens.refresh_token);
    expect(decodeJwt(renewed.access_token).aud).toBe(RESOURCE);

    const reused = await refresh(tokens.refresh_token as string);
    expect(reused.status).toBe(400);
    expect(((await reused.json()) as { error: string }).error).toBe("invalid_grant");
    expect((await refresh(renewed.refresh_token)).status).toBe(200);
  });

  it("requires PKCE S256 and the right code_verifier", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    const { body } = await registerClient(server);
    const clientId = body.client_id as string;
    const { challenge } = pkce();

    const broken: Record<string, string | null>[] = [{ code_challenge_method: "plain" }, { code_challenge: null }, { code_challenge_method: null }];
    for (const extra of broken) {
      const response = await call(server, authorizeUrl(clientId, challenge, extra));
      expect(response.status).toBe(303);
      const back = new URL(response.headers.get("location")!);
      expect(back.searchParams.get("error")).toBe("invalid_request");
      expect(back.searchParams.get("state")).toBe("state-1");
    }

    const back = await approve(server, authorizeUrl(clientId, challenge));
    const wrong = await call(
      server,
      "/token",
      form({ grant_type: "authorization_code", client_id: clientId, code: back.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: pkce().verifier }),
    );
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("requires exactly one resource indicator and keeps it through the token request", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    const { body } = await registerClient(server);
    const clientId = body.client_id as string;
    const { verifier, challenge } = pkce();

    const missing = await call(server, authorizeUrl(clientId, challenge, { resource: null }));
    expect(new URL(missing.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");

    const back = await approve(server, authorizeUrl(clientId, challenge));
    const other = await call(
      server,
      "/token",
      form({ grant_type: "authorization_code", client_id: clientId, code: back.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier, resource: "http://evil.localhost/api/mcp" }),
    );
    expect(((await other.json()) as { error: string }).error).toBe("invalid_target");
  });

  it("never redirects to an unregistered redirect_uri or for an unknown client", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    const { body } = await registerClient(server);
    const { challenge } = pkce();

    const wrongRedirect = await call(server, authorizeUrl(body.client_id as string, challenge, { redirect_uri: "http://127.0.0.1:9999/callback" }));
    expect(wrongRedirect.status).toBe(400);
    expect(wrongRedirect.headers.get("location")).toBeNull();
    const unknown = await call(server, authorizeUrl("nobody", challenge));
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get("location")).toBeNull();
  });

  it("uses each code once and refuses an expired code or consent", async () => {
    let clock = 1_000_000;
    const server = await createDevAuthServer({ issuer: ISSUER, now: () => clock });
    const { body } = await registerClient(server);
    const clientId = body.client_id as string;
    const { verifier, challenge } = pkce();
    const exchange = (code: string) =>
      call(server, "/token", form({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: verifier }));

    const code = (await approve(server, authorizeUrl(clientId, challenge))).searchParams.get("code")!;
    expect((await exchange(code)).status).toBe(200);
    expect((await exchange(code)).status).toBe(400);

    const late = (await approve(server, authorizeUrl(clientId, challenge))).searchParams.get("code")!;
    clock += 61;
    expect((await exchange(late)).status).toBe(400);

    const page = await (await call(server, authorizeUrl(clientId, challenge))).text();
    clock += 601;
    const consent = /name="consent" value="([^"]+)"/.exec(page)![1];
    expect((await call(server, "/authorize", form({ consent, decision: "approve" }))).status).toBe(400);
  });

  it("registers public clients with safe redirect URIs only", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    expect((await registerClient(server, { redirect_uris: ["http://attacker.example/cb"] })).response.status).toBe(400);
    expect((await registerClient(server, { redirect_uris: [] })).response.status).toBe(400);
    expect((await registerClient(server, { token_endpoint_auth_method: "client_secret_basic" })).response.status).toBe(400);
    const ok = await registerClient(server);
    expect(ok.response.status).toBe(201);
    expect(ok.body).toMatchObject({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
  });

  it("knows a pre-registered client without registration", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER, staticClients: [{ clientId: "blog-agent", redirectUris: [REDIRECT] }] });
    const back = await approve(server, authorizeUrl("blog-agent", pkce().challenge));
    expect(back.searchParams.get("code")).toBeTruthy();
  });

  it("escapes what the client registered when showing the consent page", async () => {
    const server = await createDevAuthServer({ issuer: ISSUER });
    const { body } = await registerClient(server, { client_name: "<script>alert(1)</script>" });
    const html = await (await call(server, authorizeUrl(body.client_id as string, pkce().challenge))).text();
    expect(html).not.toContain("<script>");
    expect(html).toContain("&#60;script&#62;");
    expect(html).toContain("Never deploy this");
  });
});

describe("starting the development authorization server", () => {
  it("refuses to run on Vercel or with NODE_ENV=production", () => {
    expect(productionRefusal({ VERCEL: "1" })).toContain("VERCEL");
    expect(productionRefusal({ NODE_ENV: "production" })).toContain("production");
    expect(productionRefusal({ NODE_ENV: "development" })).toBeUndefined();
  });

  it("reads its settings", () => {
    expect(readSettings({})).toEqual({ port: 9000, accessTokenTtlSeconds: 300, staticClients: [] });
    expect(readSettings({ DEV_AUTH_PORT: "9100", DEV_AUTH_ACCESS_TOKEN_TTL: "20", DEV_AUTH_CLIENT_ID: "blog-agent" })).toEqual({
      port: 9100,
      accessTokenTtlSeconds: 20,
      staticClients: [{ clientId: "blog-agent", redirectUris: [REDIRECT] }],
    });
    expect(() => readSettings({ DEV_AUTH_ACCESS_TOKEN_TTL: "0" })).toThrow("positive whole number");
  });

  it("listens on 127.0.0.1 only and answers over HTTP", async () => {
    const port = await new Promise<number>((resolve) => {
      const probe = createNetServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });
    const { server, issuer } = await startDevAuthServer({ port, accessTokenTtlSeconds: 60, staticClients: [] }, () => {});
    try {
      expect(server.address()).toMatchObject({ address: "127.0.0.1", port });
      const metadata = (await (await fetch(`${issuer}/.well-known/oauth-authorization-server`)).json()) as { issuer: string };
      expect(metadata.issuer).toBe(`http://127.0.0.1:${port}`);
      const registered = await fetch(`${issuer}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [REDIRECT] }),
      });
      expect(registered.status).toBe(201);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

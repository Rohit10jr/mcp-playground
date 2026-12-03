// DEVELOPMENT ONLY. NEVER DEPLOY THIS.
//
// A tiny OAuth 2.1 authorization server so the blog's protected MCP endpoint
// can be tried on one computer without an identity provider account. It does
// what an identity provider does for an MCP server, and nothing more:
//
//   metadata (RFC 8414)   GET  /.well-known/oauth-authorization-server
//   signing keys (JWKS)   GET  /jwks
//   registration (RFC 7591, Dynamic Client Registration)  POST /register
//   login + consent       GET  /authorize -> an "Approve" page -> POST /authorize
//   tokens                POST /token  (authorization_code, refresh_token)
//
// There are no passwords: whoever clicks "Approve" is the fixed user
// "demo-user". Everything lives in memory and is gone on restart, including
// the signing key, so tokens from an earlier run stop working. It listens on
// 127.0.0.1 only and refuses to start when VERCEL or NODE_ENV=production is
// set.
//
// Run it from blog/:  npm run auth:dev
//
// Imports only Node built-ins and jose, so it runs with Node's built-in
// TypeScript support and needs no build step.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

type Env = Record<string, string | undefined>;

export type DevAuthServerOptions = {
  // The issuer identifier, e.g. http://127.0.0.1:9000 (no trailing slash).
  issuer: string;
  accessTokenTtlSeconds?: number;
  refreshTokenTtlSeconds?: number;
  // Clients known without registration (for identity providers without
  // Dynamic Client Registration, where a client_id is created by hand).
  staticClients?: { clientId: string; redirectUris: string[] }[];
  log?: (line: string) => void;
  // Seconds since the epoch; tests move the clock.
  now?: () => number;
};

export type DevAuthServer = {
  issuer: string;
  handle(request: Request): Promise<Response>;
};

type Client = { clientId: string; name: string; redirectUris: string[]; grantTypes: string[] };
type Grant = { clientId: string; redirectUri: string; resource: string; scope: string; codeChallenge: string; state: string | null };

export const DEFAULT_PORT = 9000;
export const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 300;
const DEFAULT_REFRESH_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const CODE_TTL_SECONDS = 60;
const CONSENT_TTL_SECONDS = 600;
const MAX_ENTRIES = 1000;
const MAX_BODY_BYTES = 64 * 1024;
export const DEMO_USER = "demo-user";

export async function createDevAuthServer(options: DevAuthServerOptions): Promise<DevAuthServer> {
  const issuer = options.issuer;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const log = options.log ?? (() => {});
  const accessTtl = options.accessTokenTtlSeconds ?? DEFAULT_ACCESS_TOKEN_TTL_SECONDS;
  const refreshTtl = options.refreshTokenTtlSeconds ?? DEFAULT_REFRESH_TOKEN_TTL_SECONDS;

  // A new key pair on every start. Only the public half is published; the
  // blog checks token signatures with it.
  const kid = randomUUID();
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" };

  const clients = new Map<string, Client>();
  for (const client of options.staticClients ?? []) {
    clients.set(client.clientId, {
      clientId: client.clientId,
      name: "pre-registered client",
      redirectUris: client.redirectUris,
      grantTypes: ["authorization_code", "refresh_token"],
    });
  }
  const consents = new Map<string, Grant & { expiresAt: number }>();
  const codes = new Map<string, Grant & { expiresAt: number }>();
  const refreshTokens = new Map<string, { clientId: string; resource: string; scope: string; expiresAt: number }>();

  const metadata = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    // PKCE with S256 only. MCP clients refuse an authorization server that
    // does not list it.
    code_challenge_methods_supported: ["S256"],
    // Public clients only: a CLI or desktop app cannot keep a secret.
    token_endpoint_auth_methods_supported: ["none"],
    // The `iss` parameter on the redirect back (RFC 9207), which lets the
    // client check the answer came from the server it started the login at.
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: false,
  };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    let response: Response;
    try {
      switch (route) {
        case "GET /.well-known/oauth-authorization-server":
        case "GET /.well-known/openid-configuration":
          response = Response.json(metadata);
          break;
        case "GET /jwks":
          response = Response.json({ keys: [publicJwk] });
          break;
        case "POST /register":
          response = await register(request);
          break;
        case "GET /authorize":
          response = authorize(url.searchParams);
          break;
        case "POST /authorize":
          response = approve(new URLSearchParams(await request.text()));
          break;
        case "POST /token":
          response = await token(new URLSearchParams(await request.text()));
          break;
        case "GET /":
          response = new Response("Development-only OAuth authorization server. Never deploy this.\n");
          break;
        default:
          response = new Response("Not found\n", { status: 404 });
      }
    } catch (error) {
      log(`[dev-auth] ${route} failed: ${error instanceof Error ? error.message : String(error)}`);
      response = oauthError(500, "server_error", "Unexpected error");
    }
    log(`[dev-auth] ${route} -> ${response.status}`);
    return response;
  }

  // Dynamic Client Registration (RFC 7591): the client sends its name and
  // where to send the browser back; it gets a client_id. Only public clients
  // with exact redirect URIs (https, or http on 127.0.0.1/localhost).
  async function register(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => undefined)) as Record<string, unknown> | undefined;
    if (!body || typeof body !== "object") {
      return oauthError(400, "invalid_client_metadata", "The body must be a JSON object");
    }
    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || !redirectUris.every(isAllowedRedirectUri)) {
      return oauthError(400, "invalid_redirect_uri", "redirect_uris must be https URLs or http URLs on 127.0.0.1 or localhost");
    }
    const authMethod = body.token_endpoint_auth_method ?? "none";
    if (authMethod !== "none") {
      return oauthError(400, "invalid_client_metadata", "Only public clients (token_endpoint_auth_method none) are supported");
    }
    const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ["authorization_code"];
    if (!grantTypes.every((grant) => grant === "authorization_code" || grant === "refresh_token")) {
      return oauthError(400, "invalid_client_metadata", "Only authorization_code and refresh_token are supported");
    }
    if (clients.size >= MAX_ENTRIES) {
      return oauthError(503, "temporarily_unavailable", "Too many registered clients; restart the server");
    }
    const client: Client = {
      clientId: `dev-${randomBytes(12).toString("base64url")}`,
      name: typeof body.client_name === "string" ? body.client_name.slice(0, 100) : "unnamed client",
      redirectUris: redirectUris as string[],
      grantTypes: grantTypes as string[],
    };
    clients.set(client.clientId, client);
    return Response.json(
      {
        client_id: client.clientId,
        client_id_issued_at: now(),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: client.grantTypes,
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      { status: 201, headers: NO_STORE },
    );
  }

  // The authorization request. Problems with the client or redirect_uri are
  // shown on a page, never redirected: sending the browser to an
  // unregistered address is how open-redirect attacks work. Other problems
  // go back to the client as ?error=...
  function authorize(params: URLSearchParams): Response {
    const client = clients.get(params.get("client_id") ?? "");
    const redirectUri = params.get("redirect_uri") ?? "";
    if (!client) {
      return page(400, "Unknown client", "<p>This client_id is not registered here. Was the server restarted? Start the client again.</p>");
    }
    if (!client.redirectUris.includes(redirectUri)) {
      return page(400, "Unknown redirect_uri", "<p>The redirect_uri is not one the client registered.</p>");
    }
    const state = params.get("state");
    const fail = (error: string, description: string) => redirectBack(redirectUri, { error, error_description: description, state });

    if (params.get("response_type") !== "code") {
      return fail("unsupported_response_type", "Only response_type=code is supported");
    }
    // PKCE (S256): the client sends the SHA-256 of a secret it keeps; only
    // the holder of that secret can exchange the code at /token.
    const codeChallenge = params.get("code_challenge") ?? "";
    if (params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
      return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
    }
    // The resource indicator (RFC 8707): which server the token is for. It
    // becomes the token's `aud`, so the token works at that server only.
    const resources = params.getAll("resource");
    if (resources.length !== 1 || !isResourceUri(resources[0])) {
      return fail("invalid_target", "Exactly one resource parameter (an absolute URL without a fragment) is required");
    }
    if (consents.size >= MAX_ENTRIES) {
      return fail("temporarily_unavailable", "Too many logins in progress; restart the server");
    }

    // What the person agrees to is kept here, not in the form, so the page
    // cannot be edited to approve something else.
    const consentId = randomBytes(24).toString("base64url");
    const grant: Grant = { clientId: client.clientId, redirectUri, resource: resources[0], scope: params.get("scope") ?? "", codeChallenge, state };
    consents.set(consentId, { ...grant, expiresAt: now() + CONSENT_TTL_SECONDS });

    const redirectHost = new URL(redirectUri).host;
    return page(
      200,
      "Allow access?",
      `<p><strong>${escapeHtml(client.name)}</strong> wants to use <strong>${escapeHtml(grant.resource)}</strong> as <strong>${DEMO_USER}</strong>.</p>
<dl>
  <dt>Client ID</dt><dd><code>${escapeHtml(client.clientId)}</code></dd>
  <dt>After approving, your browser goes to</dt><dd><code>${escapeHtml(redirectHost)}</code></dd>
  <dt>Scope</dt><dd><code>${escapeHtml(grant.scope || "(none requested)")}</code></dd>
</dl>
<form method="post" action="/authorize">
  <input type="hidden" name="consent" value="${consentId}">
  <button type="submit" name="decision" value="approve">Approve</button>
</form>`,
    );
  }

  function approve(form: URLSearchParams): Response {
    const consentId = form.get("consent") ?? "";
    const consent = consents.get(consentId);
    consents.delete(consentId);
    if (!consent || consent.expiresAt < now() || form.get("decision") !== "approve") {
      return page(400, "Login expired", "<p>This approval page is no longer valid. Start the login again from the client.</p>");
    }
    const code = randomBytes(32).toString("base64url");
    codes.set(code, { ...consent, expiresAt: now() + CODE_TTL_SECONDS });
    log(`[dev-auth] ${DEMO_USER} approved client ${consent.clientId} for ${consent.resource}`);
    return redirectBack(consent.redirectUri, { code, state: consent.state });
  }

  // Back to the client's redirect_uri with `iss` (RFC 9207) and the `state`
  // it sent. 303 makes the browser follow with GET after the form POST.
  function redirectBack(redirectUri: string, params: Record<string, string | null>): Response {
    const back = new URL(redirectUri);
    for (const [name, value] of Object.entries(params)) {
      if (value !== null) {
        back.searchParams.set(name, value);
      }
    }
    back.searchParams.set("iss", issuer);
    return new Response(null, { status: 303, headers: { location: back.href, "cache-control": "no-store" } });
  }

  async function token(form: URLSearchParams): Promise<Response> {
    const client = clients.get(form.get("client_id") ?? "");
    if (!client) {
      return oauthError(401, "invalid_client", "Unknown client_id");
    }
    const grantType = form.get("grant_type");
    const resource = form.get("resource");

    if (grantType === "authorization_code") {
      const code = form.get("code") ?? "";
      const grant = codes.get(code);
      // A code works once, for the client it was issued to, within a minute.
      codes.delete(code);
      if (!grant || grant.expiresAt < now() || grant.clientId !== client.clientId) {
        return oauthError(400, "invalid_grant", "The code is unknown, used or expired");
      }
      if (form.get("redirect_uri") !== grant.redirectUri) {
        return oauthError(400, "invalid_grant", "redirect_uri does not match the authorization request");
      }
      const verifier = form.get("code_verifier") ?? "";
      if (createHash("sha256").update(verifier).digest("base64url") !== grant.codeChallenge) {
        return oauthError(400, "invalid_grant", "code_verifier does not match the code_challenge");
      }
      if (resource !== null && resource !== grant.resource) {
        return oauthError(400, "invalid_target", "resource differs from the authorization request");
      }
      return issueTokens(client, grant.resource, grant.scope);
    }

    if (grantType === "refresh_token") {
      const presented = form.get("refresh_token") ?? "";
      const stored = refreshTokens.get(presented);
      // Refresh tokens rotate: each one works once and is replaced by a new
      // one (required for public clients by OAuth 2.1).
      refreshTokens.delete(presented);
      if (!stored || stored.expiresAt < now() || stored.clientId !== client.clientId) {
        return oauthError(400, "invalid_grant", "The refresh token is unknown, used or expired");
      }
      if (resource !== null && resource !== stored.resource) {
        return oauthError(400, "invalid_target", "resource differs from the original grant");
      }
      const requested = form.get("scope");
      const granted = stored.scope.split(" ").filter(Boolean);
      if (requested !== null && !requested.split(" ").filter(Boolean).every((scope) => granted.includes(scope))) {
        return oauthError(400, "invalid_scope", "A refresh cannot add scopes");
      }
      return issueTokens(client, stored.resource, requested ?? stored.scope);
    }

    return oauthError(400, "unsupported_grant_type", "Only authorization_code and refresh_token are supported");
  }

  // The access token is a JWT the blog can check on its own with /jwks:
  // who (sub), for which server (aud = the requested resource), from whom
  // (iss), until when (exp), for which client and scopes.
  async function issueTokens(client: Client, resource: string, scope: string): Promise<Response> {
    const issuedAt = now();
    const accessToken = await new SignJWT({ client_id: client.clientId, ...(scope ? { scope } : {}) })
      .setProtectedHeader({ alg: "ES256", kid, typ: "at+jwt" })
      .setIssuer(issuer)
      .setSubject(DEMO_USER)
      .setAudience(resource)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + accessTtl)
      .setJti(randomUUID())
      .sign(privateKey);
    const body: Record<string, unknown> = { access_token: accessToken, token_type: "Bearer", expires_in: accessTtl };
    if (scope) {
      body.scope = scope;
    }
    if (client.grantTypes.includes("refresh_token")) {
      if (refreshTokens.size >= MAX_ENTRIES) {
        refreshTokens.delete(refreshTokens.keys().next().value!);
      }
      const refreshToken = randomBytes(32).toString("base64url");
      refreshTokens.set(refreshToken, { clientId: client.clientId, resource, scope, expiresAt: issuedAt + refreshTtl });
      body.refresh_token = refreshToken;
    }
    log(`[dev-auth] issued an access token for ${DEMO_USER}, client ${client.clientId}, aud ${resource}, valid ${accessTtl} s`);
    return Response.json(body, { headers: NO_STORE });
  }

  return { issuer, handle };
}

const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };

function oauthError(status: number, error: string, description: string): Response {
  return Response.json({ error, error_description: description }, { status, headers: NO_STORE });
}

function isLoopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

function isAllowedRedirectUri(value: unknown): boolean {
  if (typeof value !== "string" || value.includes("#")) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
  } catch {
    return false;
  }
}

function isResourceUri(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !value.includes("#");
  } catch {
    return false;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(status: number, title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - development authorization server</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem}
.warning{background:#fee;border:2px solid #c00;padding:.5rem 1rem}dt{font-weight:bold;margin-top:.5rem}
button{font-size:1.1rem;padding:.5rem 1.5rem;margin-top:1rem}</style></head>
<body><p class="warning">Development-only authorization server. Never deploy this.</p>
<h1>${escapeHtml(title)}</h1>
${body}
</body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}

// Why the server will not start here, or undefined when it may.
export function productionRefusal(env: Env): string | undefined {
  if (env.VERCEL) {
    return "VERCEL is set: this development-only server must never run on Vercel.";
  }
  if (env.NODE_ENV === "production") {
    return "NODE_ENV=production: this development-only server must never run in production.";
  }
  return undefined;
}

export type DevAuthSettings = {
  port: number;
  accessTokenTtlSeconds: number;
  staticClients: { clientId: string; redirectUris: string[] }[];
};

export function readSettings(env: Env): DevAuthSettings {
  const number = (name: string, fallback: number) => {
    const raw = env[name]?.trim();
    if (!raw) {
      return fallback;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error(`${name} must be a positive whole number, got "${raw}".`);
    }
    return value;
  };
  const clientId = env.DEV_AUTH_CLIENT_ID?.trim();
  return {
    port: number("DEV_AUTH_PORT", DEFAULT_PORT),
    accessTokenTtlSeconds: number("DEV_AUTH_ACCESS_TOKEN_TTL", DEFAULT_ACCESS_TOKEN_TTL_SECONDS),
    staticClients: clientId
      ? [{ clientId, redirectUris: [env.DEV_AUTH_CLIENT_REDIRECT_URI?.trim() || "http://127.0.0.1:8765/callback"] }]
      : [],
  };
}

// Binds to 127.0.0.1 only: nothing outside this computer can reach it.
export async function startDevAuthServer(
  settings: DevAuthSettings,
  log: (line: string) => void = console.log,
): Promise<{ server: Server; issuer: string }> {
  const issuer = `http://127.0.0.1:${settings.port}`;
  const auth = await createDevAuthServer({
    issuer,
    accessTokenTtlSeconds: settings.accessTokenTtlSeconds,
    staticClients: settings.staticClients,
    log,
  });
  const server = createServer((incoming, outgoing) => {
    serve(auth, issuer, incoming, outgoing).catch((error: unknown) => {
      log(`[dev-auth] ${error instanceof Error ? error.message : String(error)}`);
      if (!outgoing.headersSent) {
        outgoing.writeHead(500).end();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(settings.port, "127.0.0.1", () => resolve());
  });
  return { server, issuer };
}

async function serve(auth: DevAuthServer, issuer: string, incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      outgoing.writeHead(413).end();
      return;
    }
    chunks.push(chunk as Buffer);
  }
  const method = incoming.method ?? "GET";
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") {
      headers.set(name, value);
    }
  }
  const request = new Request(new URL(incoming.url ?? "/", issuer), {
    method,
    headers,
    ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
  });
  const response = await auth.handle(request);
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

const BANNER = [
  "=====================================================================",
  "  DEVELOPMENT-ONLY OAUTH AUTHORIZATION SERVER. NEVER DEPLOY THIS.",
  `  Anyone who opens its approval page logs in as "${DEMO_USER}".`,
  "  No passwords, in-memory state, a new signing key on every start.",
  "=====================================================================",
];

async function main(): Promise<number> {
  const refusal = productionRefusal(process.env);
  if (refusal) {
    console.error(`Refusing to start: ${refusal}`);
    return 1;
  }
  let settings: DevAuthSettings;
  try {
    settings = readSettings(process.env);
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
  let issuer: string;
  try {
    ({ issuer } = await startDevAuthServer(settings));
  } catch (error) {
    console.error(`Could not listen on 127.0.0.1:${settings.port} (${(error as NodeJS.ErrnoException).code ?? error}). Set DEV_AUTH_PORT.`);
    return 1;
  }
  BANNER.forEach((line) => console.log(line));
  console.log(`Issuer:             ${issuer}`);
  console.log(`Metadata:           ${issuer}/.well-known/oauth-authorization-server`);
  console.log(`Access tokens last: ${settings.accessTokenTtlSeconds} s (DEV_AUTH_ACCESS_TOKEN_TTL)`);
  for (const client of settings.staticClients) {
    console.log(`Pre-registered:     client_id ${client.clientId}, redirect ${client.redirectUris.join(", ")}`);
  }
  console.log(`Start the blog with MCP_AUTH_ISSUER=${issuer}. Stop this server with Ctrl+C.`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => {
    if (code !== 0) {
      process.exit(code);
    }
  });
}

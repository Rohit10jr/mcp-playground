import { createHash, randomBytes } from "node:crypto";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";

// An in-process stand-in for an OAuth-protected MCP server such as Notion's:
// the same discovery documents, Dynamic Client Registration, /authorize with
// PKCE, /token for both grants, and an MCP endpoint that answers 401 with a
// WWW-Authenticate header until it gets a valid bearer token. Like
// test-server.ts it is reached through an injected `fetch`, so no port is
// opened; only the agent's own callback listener on 127.0.0.1 is real.
//
// Options shape it like the blog instead: another MCP path, the metadata at
// a URL only the 401 answer names, no Dynamic Client Registration but a
// client_id created by hand.
export type OAuthServerOptions = {
  mcpPath?: string;
  resourceMetadataPath?: string;
  registration?: boolean;
  preRegistered?: { clientId: string; redirectUri: string }[];
};

export function createOAuthServer(origin = "https://notion.test", options: OAuthServerOptions = {}) {
  const mcpPath = options.mcpPath ?? "/mcp";
  const mcpUrl = `${origin}${mcpPath}`;
  const resourceMetadataPath = options.resourceMetadataPath ?? `/.well-known/oauth-protected-resource${mcpPath}`;
  const resourceMetadataUrl = `${origin}${resourceMetadataPath}`;
  const registration = options.registration ?? true;
  const mcp = createMcpHandler(() => createPagesServer());

  const clients = new Map<string, { redirectUris: string[] }>(
    (options.preRegistered ?? []).map(({ clientId, redirectUri }) => [clientId, { redirectUris: [redirectUri] }]),
  );
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string }>();
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();

  // What happened, for the tests to check.
  const seen = {
    registrations: [] as Record<string, unknown>[],
    authorizations: 0,
    clientIds: [] as (string | null)[],
    challengeMethods: [] as (string | null)[],
    mcpRequests: 0,
    grants: [] as string[],
    resources: [] as (string | null)[],
    issued: [] as string[],
  };
  // Switches the tests flip to make the server misbehave.
  // `open`: the MCP endpoint needs no token (a blog with auth off).
  const behaviour = { denyAccess: false, rejectRefresh: false, wrongState: false, open: false };

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const oauthError = (error: string, description: string) => json({ error, error_description: description }, 400);
  const secret = () => randomBytes(12).toString("base64url");

  function issueTokens() {
    const access = `at-${secret()}`;
    const refresh = `rt-${secret()}`;
    accessTokens.add(access);
    refreshTokens.add(refresh);
    seen.issued.push(access, refresh);
    return json({ access_token: access, token_type: "Bearer", expires_in: 3600, refresh_token: refresh, scope: "default" });
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === resourceMetadataPath) {
      return json({ resource: mcpUrl, authorization_servers: [origin], scopes_supported: ["default"] });
    }
    if (url.pathname === mcpPath) {
      seen.mcpRequests++;
      const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
      if (!behaviour.open && (!token || !accessTokens.has(token))) {
        // What tells a client it must log in, and where to start looking.
        return new Response(null, {
          status: 401,
          headers: {
            "www-authenticate": `Bearer realm="OAuth", resource_metadata="${resourceMetadataUrl}", scope="default"`,
          },
        });
      }
      return mcp.fetch(request);
    }
    switch (url.pathname) {
      case "/.well-known/oauth-authorization-server":
        return json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          ...(registration ? { registration_endpoint: `${origin}/register` } : {}),
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          scopes_supported: ["default"],
          authorization_response_iss_parameter_supported: true,
        });

      case "/register": {
        if (!registration) {
          break;
        }
        const metadata = (await request.json()) as Record<string, unknown>;
        seen.registrations.push(metadata);
        const clientId = `client-${secret()}`;
        clients.set(clientId, { redirectUris: metadata.redirect_uris as string[] });
        return json({ ...metadata, client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000) }, 201);
      }

      case "/authorize": {
        seen.authorizations++;
        const params = url.searchParams;
        seen.clientIds.push(params.get("client_id"));
        seen.challengeMethods.push(params.get("code_challenge_method"));
        const client = clients.get(params.get("client_id") ?? "");
        const redirectUri = params.get("redirect_uri") ?? "";
        if (!client || !client.redirectUris.includes(redirectUri)) {
          return new Response("unknown client or redirect_uri", { status: 400 });
        }
        if (params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")) {
          return new Response("PKCE S256 required", { status: 400 });
        }
        seen.resources.push(params.get("resource"));
        const back = new URL(redirectUri);
        back.searchParams.set("state", behaviour.wrongState ? "forged" : (params.get("state") ?? ""));
        back.searchParams.set("iss", origin);
        if (behaviour.denyAccess) {
          back.searchParams.set("error", "access_denied");
          back.searchParams.set("error_description", "The user declined.");
        } else {
          const code = `code-${secret()}`;
          seen.issued.push(code);
          codes.set(code, { clientId: params.get("client_id")!, redirectUri, challenge: params.get("code_challenge")! });
          back.searchParams.set("code", code);
        }
        return new Response(null, { status: 302, headers: { location: back.href } });
      }

      case "/token": {
        const form = new URLSearchParams(await request.text());
        const grant = form.get("grant_type") ?? "";
        seen.grants.push(grant);
        seen.resources.push(form.get("resource"));
        if (!clients.has(form.get("client_id") ?? "")) {
          return json({ error: "invalid_client" }, 401);
        }
        if (grant === "authorization_code") {
          const code = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const verifier = form.get("code_verifier") ?? "";
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          if (!code || code.redirectUri !== form.get("redirect_uri") || code.challenge !== challenge) {
            return oauthError("invalid_grant", "bad code, redirect_uri or code_verifier");
          }
          return issueTokens();
        }
        if (grant === "refresh_token") {
          const refresh = form.get("refresh_token") ?? "";
          if (behaviour.rejectRefresh || !refreshTokens.delete(refresh)) {
            return oauthError("invalid_grant", "refresh token revoked");
          }
          return issueTokens();
        }
        return oauthError("unsupported_grant_type", grant);
      }

    }
    return new Response("not found", { status: 404 });
  }

  return {
    url: mcpUrl,
    seen,
    behaviour,
    fetch: (input: string | URL, init?: RequestInit) => handle(new Request(input, init)),
    // Every access token stops working, as when they expire.
    expireAccessTokens: () => accessTokens.clear(),
    // The test "browser": opens the authorization URL (the user is assumed
    // to allow access) and follows the redirect back to the agent's real
    // callback listener on 127.0.0.1.
    browser: async (authorizationUrl: URL) => {
      const response = await handle(new Request(authorizationUrl));
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`authorize failed: ${response.status} ${await response.text()}`);
      }
      await fetch(location);
    },
  };
}

// Two tools shaped like a notes service: one read-only, one destructive.
function createPagesServer(): McpServer {
  const server = new McpServer({ name: "pages", version: "1.0.0" });
  const pages = [{ id: "pg1", title: "Project Ideas" }];
  server.registerTool(
    "search",
    { description: "Search pages.", annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: "text", text: JSON.stringify(pages) }] }),
  );
  server.registerTool(
    "trash_page",
    {
      description: "Move a page to the trash.",
      inputSchema: fromJsonSchema<{ id: string }>({
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => ({ content: [{ type: "text", text: `Trashed ${id}` }] }),
  );
  return server;
}

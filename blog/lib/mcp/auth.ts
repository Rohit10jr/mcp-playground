import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import { generateProtectedResourceMetadata, getPublicOrigin, metadataCorsOptionsRequestHandler, withMcpAuth } from "mcp-handler";
import { AuthConfigError, loadAuthConfig, type AuthConfig } from "./auth-config";
import { createTokenVerifier, type FetchFn, type TokenVerifier } from "./token-verifier";

type Env = Record<string, string | undefined>;
type Handler = (request: Request) => Promise<Response>;

// Where the MCP endpoint lives. Its full public URL is the server's
// "canonical resource URI": the value clients send as `resource` when they
// ask for a token, and the `aud` the token must then carry.
export const MCP_PATH = "/api/mcp";

export type McpAuth = {
  enabled: boolean;
  // Wraps the MCP handler: requests need a valid bearer token when enabled.
  protect(handler: Handler): Handler;
  // The protected resource metadata document (RFC 9728) and its CORS
  // preflight; 404 when auth is off.
  metadata(request: Request): Response;
  metadataOptions(request: Request): Response;
};

export type McpAuthDeps = {
  fetch?: FetchFn;
  jwksCooldownMs?: number;
  warn?: (line: string) => void;
};

// The blog as an OAuth resource server. The roles, as the MCP authorization
// spec names them:
// - the MCP client (Claude, ChatGPT, our agent) gets a token and sends it;
// - this server (the resource server) only CHECKS tokens;
// - an external authorization server (an identity provider) logs the person
//   in and issues the tokens.
// The server never sees a password and never issues a token. On a request
// without a valid token it answers 401 with a WWW-Authenticate header that
// points at the metadata document; that document names the authorization
// server, which is all a client needs to start the login.
export function createMcpAuth(env: Env = process.env, deps: McpAuthDeps = {}): McpAuth {
  let config: AuthConfig | undefined;
  try {
    config = loadAuthConfig(env);
  } catch (error) {
    if (error instanceof AuthConfigError) {
      return misconfigured(error.message, deps.warn ?? console.error);
    }
    throw error;
  }
  if (!config) {
    return disabled(env, deps.warn ?? console.warn);
  }

  const settings = config;
  const verifier = createTokenVerifier({
    issuer: settings.issuer,
    ...(settings.jwksUrl ? { jwksUrl: settings.jwksUrl } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.jwksCooldownMs !== undefined ? { jwksCooldownMs: deps.jwksCooldownMs } : {}),
  });
  const resourceOf = (request: Request) => settings.audience ?? `${getPublicOrigin(request)}${MCP_PATH}`;

  return {
    enabled: true,
    protect(handler) {
      return async (request) => {
        const resource = resourceOf(request);
        const metadataUrl = new URL(getOAuthProtectedResourceMetadataUrl(new URL(resource)));
        // mcp-handler's withMcpAuth reads the bearer token, calls our
        // verifier and answers failures per RFC 6750: 401 + `error=
        // "invalid_token"` for a missing or bad token, 403 + `error=
        // "insufficient_scope"` when a required scope is missing, both with
        // `resource_metadata="<metadataUrl>"` (and `scope=` when scopes are
        // required). On success it puts the AuthInfo on the request, and the
        // MCP handler passes it to tools as `ctx.http.authInfo`.
        const gate = withMcpAuth(handler, (_request, token) => (token ? verify(verifier, token, resource, metadataUrl) : undefined), {
          required: true,
          requiredScopes: settings.requiredScopes,
          resourceUrl: metadataUrl.origin,
          resourceMetadataPath: metadataUrl.pathname,
        });
        return gate(request);
      };
    },
    metadata(request) {
      const document = generateProtectedResourceMetadata({
        authServerUrls: [settings.issuer],
        resourceUrl: resourceOf(request),
        additionalMetadata: {
          // Tokens are accepted in the Authorization header only, never in
          // the URL or the body.
          bearer_methods_supported: ["header"],
          resource_name: "mcp-playground blog",
          ...(settings.requiredScopes.length > 0 ? { scopes_supported: settings.requiredScopes } : {}),
        },
      });
      return Response.json(document, { headers: { ...METADATA_CORS_HEADERS, "Cache-Control": "max-age=3600" } });
    },
    metadataOptions: () => metadataCorsOptionsRequestHandler()(),
  };
}

// The same CORS headers mcp-handler's protectedResourceHandler sends, so
// MCP clients running in a browser can read the document.
const METADATA_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Max-Age": "86400",
};

async function verify(verifier: TokenVerifier, token: string, resource: string, metadataUrl: URL) {
  const info = await verifier.verify(token, resource);
  return { ...info, resourceMetadataUrl: metadataUrl.href };
}

const notFound = () => new Response("Not found", { status: 404 });

// Auth off: everything works as before. A deployment without auth gets one
// warning in its logs so an open endpoint is a visible choice.
function disabled(env: Env, warn: (line: string) => void): McpAuth {
  const production = Boolean(env.VERCEL) || env.NODE_ENV === "production";
  let warned = false;
  return {
    enabled: false,
    protect(handler) {
      return async (request) => {
        if (production && !warned) {
          warned = true;
          warn("[mcp auth] MCP_AUTH_ISSUER is not set: /api/mcp is open to anyone who knows its URL.");
        }
        return handler(request);
      };
    },
    metadata: notFound,
    metadataOptions: notFound,
  };
}

// MCP_AUTH_* is set but unusable. Failing closed: serving the endpoint open
// because of a typo in a security setting would be worse than not serving it.
function misconfigured(message: string, log: (line: string) => void): McpAuth {
  let logged = false;
  const fail = () => {
    if (!logged) {
      logged = true;
      log(`[mcp auth] ${message} The MCP endpoint answers 500 until this is fixed.`);
    }
    return Response.json({ error: "server_error", error_description: "MCP authorization is misconfigured" }, { status: 500 });
  };
  return {
    enabled: true,
    protect: () => async () => fail(),
    metadata: fail,
    metadataOptions: fail,
  };
}

let shared: McpAuth | undefined;

// One instance per server process, so the signing keys are cached between
// requests.
export function getMcpAuth(): McpAuth {
  shared ??= createMcpAuth();
  return shared;
}

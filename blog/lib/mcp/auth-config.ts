type Env = Record<string, string | undefined>;

// How the MCP endpoint is protected, read from the environment. Unset
// MCP_AUTH_ISSUER means no protection at all: the endpoint behaves exactly as
// in the earlier milestones.
export type AuthConfig = {
  // The authorization server's issuer identifier (RFC 8414). Tokens must carry
  // exactly this value in `iss`, and it is what the protected resource
  // metadata lists under `authorization_servers`.
  issuer: string;
  // The `aud` value a token must carry. Unset: the server's own public MCP
  // URL, worked out from each request.
  audience?: string;
  // Where the signing keys are. Unset: read `jwks_uri` from the issuer's
  // metadata document.
  jwksUrl?: URL;
  // Scopes every token must have; empty means none are checked.
  requiredScopes: string[];
};

export class AuthConfigError extends Error {}

export function loadAuthConfig(env: Env = process.env): AuthConfig | undefined {
  const issuer = env.MCP_AUTH_ISSUER?.trim();
  if (!issuer) {
    return undefined;
  }
  checkUrl("MCP_AUTH_ISSUER", issuer);
  // RFC 8414: an issuer identifier has no query and no fragment.
  if (new URL(issuer).search) {
    throw new AuthConfigError(`MCP_AUTH_ISSUER must not contain a query (?...), got "${issuer}".`);
  }

  const audience = env.MCP_AUTH_AUDIENCE?.trim() || undefined;
  if (audience) {
    checkUrl("MCP_AUTH_AUDIENCE", audience);
  }

  const jwks = env.MCP_AUTH_JWKS_URL?.trim() || undefined;
  if (jwks) {
    checkUrl("MCP_AUTH_JWKS_URL", jwks);
  }

  return {
    issuer,
    ...(audience ? { audience } : {}),
    ...(jwks ? { jwksUrl: new URL(jwks) } : {}),
    requiredScopes: parseScopes(env.MCP_AUTH_REQUIRED_SCOPES),
  };
}

// "mcp:read, mcp:write" or "mcp:read mcp:write" -> ["mcp:read", "mcp:write"].
export function parseScopes(value: string | undefined): string[] {
  return [...new Set((value ?? "").split(/[\s,]+/).filter(Boolean))];
}

// HTTPS is required for anything that hands out or checks tokens; plain HTTP
// is accepted only on this computer (localhost, 127.0.0.1, ::1), which is what
// the development authorization server uses.
export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function checkUrl(name: string, value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AuthConfigError(`${name} must be an absolute URL, got "${value}".`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new AuthConfigError(`${name} must use https (http is allowed only for localhost), got "${value}".`);
  }
  if (url.hash || value.includes("#")) {
    throw new AuthConfigError(`${name} must not contain a fragment (#...), got "${value}".`);
  }
}

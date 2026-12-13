import { createRemoteJWKSet, customFetch, errors, jwtVerify, type JWSAlgorithm, type JWTPayload } from "jose";
import { OAuthError, OAuthErrorCode, type AuthInfo } from "@modelcontextprotocol/server";
import { isLoopbackHost } from "./auth-config";

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export type TokenVerifierOptions = {
  issuer: string;
  // Skip discovery and read the keys from here.
  jwksUrl?: URL;
  // Replaces the global fetch for discovery and JWKS requests (tests).
  fetch?: FetchFn;
  // After a successful key download, how long an unknown `kid` must wait
  // before it may trigger another download. Stops a stream of forged tokens
  // from making the server hammer the authorization server.
  jwksCooldownMs?: number;
  // Leeway for clocks that are slightly apart when checking exp and nbf.
  clockToleranceSeconds?: number;
};

export type TokenVerifier = {
  // Resolves to who the token belongs to, or throws an OAuthError:
  // invalid_token (the client should get a new token) or server_error (we
  // could not check it, e.g. the authorization server is unreachable).
  verify(token: string, audience: string): Promise<AuthInfo>;
};

// Asymmetric signatures only. With these the server holds only the
// authorization server's PUBLIC keys and cannot mint tokens itself. "none"
// (no signature) and HS256/384/512 (a shared secret) are never accepted: an
// HS* token "signed" with the public key as the secret would otherwise pass,
// because that key is public.
export const ALLOWED_ALGORITHMS: JWSAlgorithm[] = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "Ed25519",
];

const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_CLOCK_TOLERANCE_SECONDS = 30;
const HTTP_TIMEOUT_MS = 5_000;

// Next.js extends fetch() with its own cache in route handlers. A cached
// JWKS response would hide a key rotation, so every request for keys or
// metadata asks for a fresh answer (`cache: "no-store"`); jose does the
// caching.

// Checks JWT access tokens locally with the authorization server's public
// keys (its JWKS), so no call to the authorization server is needed per
// request. The keys are downloaded once and cached; jose downloads them again
// when a token names a key id (`kid`) that is not in the cache, which is how a
// key rotation at the authorization server is picked up.
export function createTokenVerifier(options: TokenVerifierOptions): TokenVerifier {
  const fetchFn: FetchFn = options.fetch ?? ((url, init) => fetch(url, init));
  let keys: Promise<ReturnType<typeof createRemoteJWKSet>> | undefined;

  function getKeys() {
    keys ??= (async () => {
      const jwksUrl = options.jwksUrl ?? (await discoverJwksUri(options.issuer, fetchFn));
      return createRemoteJWKSet(jwksUrl, {
        cooldownDuration: options.jwksCooldownMs ?? DEFAULT_COOLDOWN_MS,
        timeoutDuration: HTTP_TIMEOUT_MS,
        [customFetch]: (url, init) => fetchFn(url, { ...init, cache: "no-store" }),
      });
    })();
    // A failed discovery is not cached: the next request tries again.
    keys.catch(() => {
      keys = undefined;
    });
    return keys;
  }

  return {
    async verify(token, audience) {
      let payload: JWTPayload;
      try {
        const jwks = await getKeys();
        // Each check below is one of the things a resource server must
        // verify before trusting a token (OAuth 2.1 section 5.2):
        // - signature, with one of the authorization server's keys, using an
        //   allowed algorithm;
        // - `iss`: issued by our authorization server, not another one;
        // - `aud`: issued FOR THIS SERVER. A token another MCP server or API
        //   received from the same authorization server must not work here
        //   (RFC 8707; the MCP spec forbids accepting or passing on tokens
        //   meant for someone else);
        // - `exp` / `nbf`: not expired, already valid. `exp` must be present.
        ({ payload } = await jwtVerify(token, jwks, {
          issuer: options.issuer,
          audience: audienceVariants(audience),
          algorithms: ALLOWED_ALGORITHMS,
          requiredClaims: ["exp"],
          clockTolerance: options.clockToleranceSeconds ?? DEFAULT_CLOCK_TOLERANCE_SECONDS,
        }));
      } catch (error) {
        throw toOAuthError(error);
      }

      return {
        token,
        clientId: stringClaim(payload, "client_id") ?? stringClaim(payload, "azp") ?? payload.sub ?? "unknown",
        scopes: scopesOf(payload),
        expiresAt: payload.exp,
        resource: new URL(audience),
        extra: { subject: payload.sub },
      };
    },
  };
}

// The token's `aud` is compared as a string; accept the canonical form with
// and without one trailing slash (the MCP spec recommends the form without).
function audienceVariants(audience: string): string[] {
  return audience.endsWith("/") ? [audience, audience.slice(0, -1)] : [audience, `${audience}/`];
}

// Scopes come as a space-separated `scope` string (RFC 9068, RFC 8693) or,
// with some identity providers, as an `scp` array or string.
export function scopesOf(payload: JWTPayload): string[] {
  const raw = payload.scope ?? payload.scp;
  if (typeof raw === "string") {
    return raw.split(" ").filter(Boolean);
  }
  if (Array.isArray(raw)) {
    return raw.filter((scope): scope is string => typeof scope === "string");
  }
  return [];
}

function stringClaim(payload: JWTPayload, name: string): string | undefined {
  const value = payload[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

// Tells the client what was wrong with the token (error_description in the
// WWW-Authenticate header), without echoing the token itself.
function toOAuthError(error: unknown): OAuthError {
  if (error instanceof OAuthError) {
    return error;
  }
  const invalid = (description: string) => new OAuthError(OAuthErrorCode.InvalidToken, description);
  if (error instanceof errors.JWTExpired) {
    return invalid("The access token has expired");
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    switch (error.claim) {
      case "aud":
        return invalid("The access token was not issued for this server (audience mismatch)");
      case "iss":
        return invalid("The access token was not issued by the expected authorization server");
      case "nbf":
        return invalid("The access token is not valid yet");
      default:
        return invalid(`The access token has an invalid "${error.claim}" claim`);
    }
  }
  if (error instanceof errors.JOSEAlgNotAllowed || error instanceof errors.JOSENotSupported) {
    return invalid("The access token uses a signing algorithm this server does not accept");
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) {
    return invalid("The access token's signature is invalid");
  }
  if (error instanceof errors.JWKSNoMatchingKey || error instanceof errors.JWKSMultipleMatchingKeys) {
    return invalid("The access token was signed with a key the authorization server does not publish");
  }
  if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid) {
    return invalid("The access token is not a signed JWT");
  }
  // Anything else means the token could not be checked at all (keys or
  // metadata unreachable or malformed). That is our problem, not the
  // client's: answering 401 would send it into a pointless new login.
  console.error(`[mcp auth] Could not verify an access token: ${describe(error)}`);
  return new OAuthError(OAuthErrorCode.ServerError, "The server could not check the access token");
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}

export class DiscoveryError extends Error {}

// The well-known URLs where an authorization server publishes its metadata.
// RFC 8414 inserts the well-known part BEFORE the issuer's path; OpenID
// Connect Discovery appends it AFTER. The MCP spec has clients try them in
// this order, and so do we.
export function metadataUrls(issuer: string): URL[] {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/$/, "");
  const at = (pathname: string) => new URL(pathname, url.origin);
  if (path === "") {
    return [at("/.well-known/oauth-authorization-server"), at("/.well-known/openid-configuration")];
  }
  return [
    at(`/.well-known/oauth-authorization-server${path}`),
    at(`/.well-known/openid-configuration${path}`),
    at(`${path}/.well-known/openid-configuration`),
  ];
}

// Finds `jwks_uri` in the issuer's metadata. The document must name exactly
// the issuer we were configured with (RFC 8414 section 3.3): a document for
// another issuer would mean trusting that issuer's keys.
export async function discoverJwksUri(issuer: string, fetchFn: FetchFn): Promise<URL> {
  const tried: string[] = [];
  for (const url of metadataUrls(issuer)) {
    let response: Response;
    try {
      response = await fetchFn(url.href, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (error) {
      tried.push(`${url.href}: ${describe(error)}`);
      continue;
    }
    if (!response.ok) {
      tried.push(`${url.href}: HTTP ${response.status}`);
      continue;
    }
    const metadata = (await response.json().catch(() => undefined)) as { issuer?: unknown; jwks_uri?: unknown } | undefined;
    if (metadata?.issuer !== issuer) {
      throw new DiscoveryError(`${url.href} names the issuer ${JSON.stringify(metadata?.issuer)}, expected "${issuer}"`);
    }
    if (typeof metadata.jwks_uri !== "string") {
      throw new DiscoveryError(`${url.href} has no jwks_uri; set MCP_AUTH_JWKS_URL`);
    }
    const jwksUri = new URL(metadata.jwks_uri);
    if (jwksUri.protocol !== "https:" && !(jwksUri.protocol === "http:" && isLoopbackHost(jwksUri.hostname))) {
      throw new DiscoveryError(`jwks_uri must use https, got ${jwksUri.href}`);
    }
    return jwksUri;
  }
  throw new DiscoveryError(`No authorization server metadata found for ${issuer} (${tried.join("; ")})`);
}

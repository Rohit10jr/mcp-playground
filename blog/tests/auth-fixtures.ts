import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK, type JWTPayload } from "jose";

export const ISSUER = "https://auth.example";
export const RESOURCE = "https://blog.example/api/mcp";

export type SigningKey = { kid: string; privateKey: CryptoKey; publicKey: CryptoKey; publicJwk: JWK };

export async function newKey(kid: string, alg: "ES256" | "RS256" = "ES256"): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  return { kid, privateKey, publicKey, publicJwk: { ...(await exportJWK(publicKey)), kid, alg, use: "sig" } };
}

// A stand-in authorization server reached through an injected fetch: its
// metadata document and its JWKS, nothing else. Keys are generated in the
// test; the published key set can be changed to simulate a key rotation.
export function fakeAuthorizationServer(keys: SigningKey[], options: { issuer?: string; metadataIssuer?: string } = {}) {
  const issuer = options.issuer ?? ISSUER;
  const origin = new URL(issuer).origin;
  let published = keys;
  const requests: string[] = [];
  const cacheModes: (RequestCache | undefined)[] = [];

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(url.pathname);
    cacheModes.push(init?.cache);
    if (url.origin !== origin) {
      return new Response("unknown host", { status: 404 });
    }
    if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
      return Response.json({ issuer: options.metadataIssuer ?? issuer, jwks_uri: `${origin}/jwks` });
    }
    if (url.pathname === "/jwks") {
      return Response.json({ keys: published.map(({ publicJwk }) => publicJwk) });
    }
    return new Response("not found", { status: 404 });
  };

  return {
    fetch,
    requests,
    cacheModes,
    jwksDownloads: () => requests.filter((path) => path === "/jwks").length,
    publish: (next: SigningKey[]) => {
      published = next;
    },
  };
}

export async function signToken(
  key: SigningKey,
  claims: JWTPayload = {},
  options: { expiresIn?: string | number; issuer?: string; audience?: string | string[] } = {},
): Promise<string> {
  const jwt = new SignJWT({ scope: "", client_id: "test-client", ...claims })
    .setProtectedHeader({ alg: key.publicJwk.alg!, kid: key.kid, typ: "at+jwt" })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? RESOURCE)
    .setSubject("demo-user")
    .setIssuedAt();
  return jwt.setExpirationTime(options.expiresIn ?? "5m").sign(key.privateKey);
}

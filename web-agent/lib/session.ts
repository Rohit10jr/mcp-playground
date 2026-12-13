import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { requestCookies, serializeCookie, clearCookie } from "./cookies";
import { deriveKey } from "./keys";

// The login to the chat page: one shared password, then a session cookie
// holding a signed JWT (HS256, with an expiry). The cookie is HttpOnly (page
// scripts cannot read it), SameSite=Lax (not sent on cross-site POSTs) and
// Secure in production (HTTPS only).
export const SESSION_COOKIE = "wa_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const ISSUER = "mcp-playground-web-agent";
const AUDIENCE = "web-agent-session";

export type Session = { id: string };

export async function createSessionToken(secret: string, now = Math.floor(Date.now() / 1000)): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + SESSION_TTL_SECONDS)
    .sign(deriveKey(secret, "session"));
}

export async function verifySessionToken(
  token: string | undefined,
  secret: string,
  now?: number,
): Promise<Session | undefined> {
  if (!token) {
    return undefined;
  }
  try {
    const { payload } = await jwtVerify(token, deriveKey(secret, "session"), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ["HS256"],
      ...(now !== undefined ? { currentDate: new Date(now * 1000) } : {}),
    });
    return payload.sub ? { id: payload.sub } : undefined;
  } catch {
    return undefined;
  }
}

export async function sessionFromRequest(request: Request, secret: string): Promise<Session | undefined> {
  return verifySessionToken(requestCookies(request).get(SESSION_COOKIE), secret);
}

export function sessionCookie(token: string, secure: boolean): string {
  return serializeCookie(SESSION_COOKIE, token, { maxAge: SESSION_TTL_SECONDS, secure });
}

export function clearSessionCookie(secure: boolean): string {
  return clearCookie(SESSION_COOKIE, { secure });
}

// Compares hashes of the two strings, so the comparison takes the same time
// whatever the input and whatever its length.
export function passwordMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

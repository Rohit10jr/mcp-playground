import { z } from "zod";
import type { StoredLogin } from "../../agent/src/login-store.ts";
import type { PendingLogin } from "../../agent/src/oauth.ts";
import type { CookieOptions } from "./cookies";
import { clearChunked, readChunked, seal, unseal, writeChunked } from "./sealed-cookies";

// Two encrypted cookies per MCP server:
// - wa_login_<server>: the stored login, what the terminal agent keeps in
//   agent/.tokens/<server>.json: the client registration and the tokens.
// - wa_pending_<server>: a login in progress, from the "Connect" click to the
//   callback: the PKCE verifier, the `state` and what discovery found. It
//   lives ten minutes.
// Both are only sent to /api routes, and only the server can read them.
export const LOGIN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const PENDING_TTL_SECONDS = 10 * 60;

export const loginCookieName = (server: string) => `wa_login_${server}`;
export const pendingCookieName = (server: string) => `wa_pending_${server}`;

export function oauthCookieOptions(secure: boolean, maxAge: number): CookieOptions {
  return { path: "/api", httpOnly: true, secure, sameSite: "Lax", maxAge };
}

const storedLogin = z.object({
  serverUrl: z.string(),
  clientInformation: z.looseObject({ client_id: z.string() }).optional(),
  tokens: z.looseObject({ access_token: z.string(), token_type: z.string() }).optional(),
});

const pendingLogin = z.object({
  state: z.string().min(1),
  codeVerifier: z.string().min(1),
  discovery: z.looseObject({ authorizationServerUrl: z.string() }).optional(),
});

const loginEnvelope = z.object({ kind: z.literal("login"), server: z.string(), login: storedLogin });
const pendingEnvelope = z.object({
  kind: z.literal("pending"),
  server: z.string(),
  serverUrl: z.string(),
  pending: pendingLogin,
});

// The value is checked again after decryption: a cookie made for another
// server or another URL (the configuration changed) is ignored.
export async function readLogin(
  cookies: Map<string, string>,
  server: string,
  serverUrl: string,
  secret: string,
): Promise<StoredLogin | undefined> {
  const parsed = loginEnvelope.safeParse(await unseal(readChunked(loginCookieName(server), cookies), secret));
  if (!parsed.success || parsed.data.server !== server || parsed.data.login.serverUrl !== serverUrl) {
    return undefined;
  }
  return parsed.data.login as StoredLogin;
}

export async function sealLogin(server: string, login: StoredLogin, secret: string): Promise<string> {
  return seal({ kind: "login", server, login }, secret, LOGIN_TTL_SECONDS);
}

export async function unsealLogin(value: string, server: string, serverUrl: string, secret: string): Promise<StoredLogin | undefined> {
  return readLogin(new Map([[`${loginCookieName(server)}.0`, value]]), server, serverUrl, secret);
}

// Set-Cookie headers that store `login`, or delete the cookie when there is
// nothing to keep.
export async function writeLogin(
  existing: Map<string, string>,
  server: string,
  login: StoredLogin | undefined,
  secret: string,
  secure: boolean,
): Promise<string[]> {
  const options = oauthCookieOptions(secure, LOGIN_TTL_SECONDS);
  if (!login) {
    return clearChunked(loginCookieName(server), existing, options);
  }
  return writeChunked(loginCookieName(server), await sealLogin(server, login, secret), existing, options);
}

export async function readPending(
  cookies: Map<string, string>,
  server: string,
  serverUrl: string,
  secret: string,
): Promise<PendingLogin | undefined> {
  const parsed = pendingEnvelope.safeParse(await unseal(readChunked(pendingCookieName(server), cookies), secret));
  if (!parsed.success || parsed.data.server !== server || parsed.data.serverUrl !== serverUrl) {
    return undefined;
  }
  return parsed.data.pending as PendingLogin;
}

export async function writePending(
  existing: Map<string, string>,
  server: string,
  serverUrl: string,
  pending: PendingLogin,
  secret: string,
  secure: boolean,
): Promise<string[]> {
  const sealed = await seal({ kind: "pending", server, serverUrl, pending }, secret, PENDING_TTL_SECONDS);
  return writeChunked(pendingCookieName(server), sealed, existing, oauthCookieOptions(secure, PENDING_TTL_SECONDS));
}

export function clearPending(existing: Map<string, string>, server: string, secure: boolean): string[] {
  return clearChunked(pendingCookieName(server), existing, oauthCookieOptions(secure, 0));
}

export function clearLogin(existing: Map<string, string>, server: string, secure: boolean): string[] {
  return clearChunked(loginCookieName(server), existing, oauthCookieOptions(secure, 0));
}

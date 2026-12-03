import { MemoryLoginStore } from "../../agent/src/login-store.ts";
import { connectServer, errorMessage, finishLogin, type CreateTransport } from "../../agent/src/mcp.ts";
import { LoginRequiredError } from "../../agent/src/oauth.ts";
import type { ServerConfig } from "../../agent/src/servers.ts";
import { defaultTransports, webOAuth } from "./connections";
import { clearLogin, clearPending, readLogin, readPending, writeLogin, writePending } from "./oauth-cookies";
import type { Settings } from "./settings";

// The OAuth login to an MCP server, from a web app. The protocol steps are
// the same as in the terminal agent (see agent/src/oauth.ts); what changes is
// that the steps happen in separate requests, with the browser in between:
//
//   POST /api/oauth/start      connect; the server answers 401; the SDK
//                              discovers, registers and builds the
//                              authorization URL. We keep the PKCE verifier,
//                              `state` and discovery in an encrypted cookie
//                              and send the browser to the URL.
//   (authorization server)     the person logs in and allows access
//   GET /api/oauth/callback    `state` picks the pending login; the SDK checks
//                              `iss` and exchanges the code; the tokens go
//                              into the login cookie.
//
// Later requests read the login cookie and connect with the stored tokens.

export type StartResult =
  | { type: "redirect"; url: string; cookies: string[] }
  | { type: "connected"; cookies: string[] }
  | { type: "error"; status: number; message: string };

export async function startLogin(
  settings: Settings,
  serverName: string,
  cookies: Map<string, string>,
  origin: string,
  createTransport: CreateTransport = defaultTransports(),
): Promise<StartResult> {
  const config = settings.servers.find(({ name }) => name === serverName);
  if (!config) {
    return { type: "error", status: 404, message: `"${serverName}" is not a configured MCP server.` };
  }
  const secret = settings.sessionSecret;
  const store = new MemoryLoginStore(config.url, await readLogin(cookies, config.name, config.url, secret));
  const stores = new Map([[config.name, store]]);
  const oauth = webOAuth({ stores, origin, interactive: true });
  try {
    const connected = await connectServer(config, { createTransport, oauth });
    await connected.client.close().catch(() => {});
    // Already logged in (or the server needs no login).
    return { type: "connected", cookies: await loginCookies(cookies, config, store, secret, settings.production) };
  } catch (error) {
    if (!(error instanceof LoginRequiredError) || !error.authorizationUrl || !error.pending) {
      return { type: "error", status: 502, message: errorMessage(error) };
    }
    return {
      type: "redirect",
      url: error.authorizationUrl.href,
      cookies: [
        // The client registration (if one was made) is kept like a login.
        ...(await loginCookies(cookies, config, store, secret, settings.production)),
        ...(await writePending(cookies, config.name, config.url, error.pending, secret, settings.production)),
      ],
    };
  }
}

async function loginCookies(
  cookies: Map<string, string>,
  config: ServerConfig,
  store: MemoryLoginStore,
  secret: string,
  secure: boolean,
): Promise<string[]> {
  return store.changed ? writeLogin(cookies, config.name, store.snapshot(), secret, secure) : [];
}

export type CallbackResult = { server: string | undefined; outcome: "connected" | "denied" | "failed"; message: string; cookies: string[] };

// The browser comes back from the authorization server. The `state` it
// carries must equal the one in a pending-login cookie: that proves this
// browser started this login here, so a forged or replayed link is refused.
export async function finishCallback(
  settings: Settings,
  params: URLSearchParams,
  cookies: Map<string, string>,
  origin: string,
  createTransport: CreateTransport = defaultTransports(),
): Promise<CallbackResult> {
  const secret = settings.sessionSecret;
  const secure = settings.production;
  const state = params.get("state");
  let match: { config: ServerConfig; pending: NonNullable<Awaited<ReturnType<typeof readPending>>> } | undefined;
  for (const config of settings.servers) {
    const pending = await readPending(cookies, config.name, config.url, secret);
    if (pending && state && pending.state === state) {
      match = { config, pending };
      break;
    }
  }
  if (!match) {
    return {
      server: undefined,
      outcome: "failed",
      message: "This login answer does not match a login started in this browser (wrong or expired state). Click Connect again.",
      cookies: [],
    };
  }

  const { config, pending } = match;
  const done = clearPending(cookies, config.name, secure);
  const error = params.get("error");
  if (error !== null) {
    // The error text comes from the address bar, so only a known code is
    // shown.
    const code = /^[a-z_]{1,40}$/.test(error) ? error : "error";
    return {
      server: config.name,
      outcome: code === "access_denied" ? "denied" : "failed",
      message:
        code === "access_denied"
          ? `Access to "${config.name}" was denied at the authorization server.`
          : `The authorization server answered with an error (${code}).`,
      cookies: done,
    };
  }

  const store = new MemoryLoginStore(config.url, await readLogin(cookies, config.name, config.url, secret));
  const oauth = webOAuth({ stores: new Map([[config.name, store]]), origin, interactive: true, pending });
  try {
    await finishLogin(config, oauth.provider(config), params, createTransport);
  } catch (exchangeError) {
    return {
      server: config.name,
      outcome: "failed",
      message: `Could not finish the login to "${config.name}": ${errorMessage(exchangeError)}`,
      cookies: done,
    };
  }
  return {
    server: config.name,
    outcome: "connected",
    message: `Connected to "${config.name}".`,
    cookies: [...done, ...(await writeLogin(cookies, config.name, store.snapshot(), secret, secure))],
  };
}

// Forgets this browser's login to a server. The tokens are not revoked at
// the authorization server; they expire there on their own.
export function disconnect(settings: Settings, serverName: string, cookies: Map<string, string>): string[] | undefined {
  const config = settings.servers.find(({ name }) => name === serverName);
  if (!config) {
    return undefined;
  }
  return [...clearLogin(cookies, config.name, settings.production), ...clearPending(cookies, config.name, settings.production)];
}

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import {
  OAuthError,
  type FetchLike,
  type OAuthClientInformationContext,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  type StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { TokenStore } from "./token-store.ts";

// How OAuth fits into MCP, in the order things happen for a server like
// Notion's (the SDK does the protocol steps; this file supplies storage, the
// browser step and the local callback):
//
//  1. The agent sends an MCP request without a token. The server answers 401
//     with `WWW-Authenticate: Bearer resource_metadata="..."`: "you need a
//     token, and this document says who issues them".
//  2. Discovery. The SDK reads that protected-resource metadata (RFC 9728),
//     which names the authorization server, then the authorization server's
//     own metadata (RFC 8414): its /authorize, /token and /register URLs and
//     what it supports.
//  3. Registration. The agent has no client_id for that server yet, so the
//     SDK registers one with Dynamic Client Registration (RFC 7591) using
//     `clientMetadata` below, and hands the result to saveClientInformation.
//  4. Authorization URL. The SDK makes a PKCE pair, asks us for a `state`,
//     builds the /authorize URL (with `resource`, RFC 8707, so the token is
//     only valid for this MCP server) and calls redirectToAuthorization.
//     connect() then fails with UnauthorizedError: a person has to log in.
//  5. The browser step (logInWithBrowser): we listen on 127.0.0.1, print the
//     URL, try to open it, and wait for the browser to come back to
//     /callback with `code` and `state`.
//  6. Token exchange. transport.finishAuth() checks the `iss` parameter,
//     sends the code plus the PKCE verifier to /token and hands the tokens
//     to saveTokens.
//  7. The agent connects again; every request now carries
//     `Authorization: Bearer <access token>`.
//
// Next start: tokens() returns the stored access token and no browser is
// needed. When the access token has expired the server answers 401 again;
// the SDK then trades the refresh token for a new access token and retries.
// If the refresh token is rejected too, it falls back to step 4.

export type LoginOptions = {
  callbackPort: number;
  timeoutMs: number;
  // Best effort only; printing the URL is the reliable path.
  openBrowser: (url: URL) => void | Promise<void>;
  log: (line: string) => void;
};

export class OAuthLoginError extends Error {}

export class AgentOAuthProvider implements OAuthClientProvider {
  readonly redirectUrl: string;
  readonly clientMetadata: OAuthClientMetadata;
  private readonly store: TokenStore;
  private readonly preRegisteredClientId: string | undefined;
  private verifier: string | undefined;
  private discovery: OAuthDiscoveryState | undefined;
  private sentState: string | undefined;
  private authorizationUrl: URL | undefined;

  constructor(store: TokenStore, callbackPort: number, preRegisteredClientId?: string) {
    this.store = store;
    this.preRegisteredClientId = preRegisteredClientId;
    // Where the browser is sent after the login. A command-line program has
    // no public web address, so it listens on the loopback interface for a
    // moment; the OAuth rules for native apps (RFC 8252) allow exactly this,
    // and nothing outside this computer can reach it. 127.0.0.1 rather than
    // "localhost" so it cannot resolve to another interface.
    this.redirectUrl = `http://127.0.0.1:${callbackPort}/callback`;
    // What we tell the authorization server about ourselves when we register.
    // A public client: a program on someone's laptop cannot keep a secret, so
    // it gets no client_secret (token_endpoint_auth_method "none") and PKCE
    // protects the code instead.
    this.clientMetadata = {
      client_name: "mcp-playground agent",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
    };
  }

  // `state` is a random value sent with the login and expected back on the
  // callback. A callback with any other value was not started by this agent
  // (for example a forged link), so it is refused. The SDK does not check it;
  // the callback listener does.
  state(): string {
    this.sentState = randomBytes(16).toString("base64url");
    return this.sentState;
  }

  get expectedState(): string | undefined {
    return this.sentState;
  }

  clientInformation(ctx?: OAuthClientInformationContext): StoredOAuthClientInformation | undefined {
    const info = this.store.read().clientInformation;
    if (this.preRegisteredClientId) {
      return this.preRegistered(info, ctx);
    }
    // A registration made for another callback port cannot be used: the
    // authorization server only redirects to the URIs registered with it.
    // Returning nothing makes the SDK register again.
    if (info && "redirect_uris" in info && !info.redirect_uris.includes(this.redirectUrl)) {
      return undefined;
    }
    return info;
  }

  // A client_id made by hand at the identity provider (BLOG_OAUTH_CLIENT_ID),
  // for providers without Dynamic Client Registration. The MCP spec puts it
  // first: "use pre-registered client information if available". It belongs
  // to one authorization server: the issuer is stored with it on first use,
  // and if the server later names another authorization server this is an
  // error to show, not a reason to register somewhere else.
  private preRegistered(
    stored: StoredOAuthClientInformation | undefined,
    ctx: OAuthClientInformationContext | undefined,
  ): StoredOAuthClientInformation {
    const clientId = this.preRegisteredClientId!;
    if (stored?.client_id !== clientId) {
      if (!ctx) {
        return { client_id: clientId };
      }
      // First use with this authorization server: remember which one.
      const bound = { client_id: clientId, issuer: ctx.issuer };
      this.store.update({ clientInformation: bound });
      return bound;
    }
    if (ctx && stored.issuer && stored.issuer.replace(/\/$/, "") !== ctx.issuer.replace(/\/$/, "")) {
      throw new OAuthLoginError(
        `The client_id ${clientId} was used with the authorization server ${stored.issuer}, but the server now names ${ctx.issuer}. ` +
          "Create a client_id there, or run the agent with --logout to forget the old one.",
      );
    }
    return stored;
  }

  saveClientInformation(clientInformation: StoredOAuthClientInformation): void {
    this.store.update({ clientInformation });
  }

  tokens(): StoredOAuthTokens | undefined {
    return this.store.read().tokens;
  }

  saveTokens(tokens: StoredOAuthTokens): void {
    this.store.update({ tokens });
  }

  // The SDK calls this instead of opening a browser itself; the agent picks
  // the URL up after connect() fails (takeAuthorizationUrl).
  redirectToAuthorization(authorizationUrl: URL): void {
    this.authorizationUrl = authorizationUrl;
  }

  takeAuthorizationUrl(): URL | undefined {
    const url = this.authorizationUrl;
    this.authorizationUrl = undefined;
    return url;
  }

  // PKCE (S256): the SDK makes a random verifier and sends only its SHA-256
  // hash (code_challenge) in the browser URL. At /token it sends the
  // verifier itself. Someone who intercepts the code on its way back cannot
  // use it without the verifier, which never left this process.
  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    if (!this.verifier) {
      throw new OAuthLoginError("No PKCE code verifier: the login was not started by this agent.");
    }
    return this.verifier;
  }

  // What discovery found (step 2). The SDK uses it on the callback to check
  // the code is exchanged at the same authorization server it came from.
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }

  // Called by the SDK when the server says stored credentials are no longer
  // valid (e.g. the refresh token was revoked), so it can start over.
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all") {
      this.store.delete();
    }
    if (scope === "client") {
      this.store.update({ clientInformation: undefined });
    }
    if (scope === "tokens") {
      this.store.update({ tokens: undefined });
    }
    if (scope === "all" || scope === "verifier") {
      this.verifier = undefined;
    }
    if (scope === "all" || scope === "discovery") {
      this.discovery = undefined;
    }
  }
}

// Step 5 and 6: the person logs in in the browser, the browser comes back to
// our local listener, and the code is exchanged for tokens.
export async function logInWithBrowser(
  serverName: string,
  provider: AgentOAuthProvider,
  transport: StreamableHTTPClientTransport,
  authorizationUrl: URL,
  options: LoginOptions,
): Promise<void> {
  const state = provider.expectedState;
  if (!state) {
    throw new OAuthLoginError("The authorization URL has no state; refusing to continue.");
  }
  // Listen first, so the browser cannot come back before anyone is there.
  const { answer } = await listenForCallback(options.callbackPort, state, options.timeoutMs);

  options.log(`"${serverName}" needs you to log in. Open this URL in your browser and allow access:`);
  options.log("");
  options.log(`  ${authorizationUrl.href}`);
  options.log("");
  options.log(`Waiting up to ${Math.round(options.timeoutMs / 1000)} s for the browser to come back to ${provider.redirectUrl} ...`);
  Promise.resolve()
    .then(() => options.openBrowser(authorizationUrl))
    .catch(() => {});

  const params = await answer;
  try {
    // finishAuth reads `code` (or `error`) and `iss` from the callback,
    // checks `iss` against the authorization server found by discovery, and
    // exchanges the code at /token with the PKCE verifier.
    await transport.finishAuth(params);
  } catch (error) {
    if (error instanceof OAuthError && error.code === "access_denied") {
      throw new OAuthLoginError(`Access was denied in the browser (access_denied), so the agent is not logged in to "${serverName}".`);
    }
    throw error;
  }
  options.log(`Logged in to "${serverName}".`);
}

// A one-shot web server on 127.0.0.1 that waits for the browser's redirect
// to /callback?code=...&state=... (or ?error=...), answers with a small page
// and shuts down. Resolves to the callback's query parameters.
export async function listenForCallback(
  port: number,
  expectedState: string,
  timeoutMs: number,
): Promise<{ answer: Promise<URLSearchParams> }> {
  let resolveAnswer!: (params: URLSearchParams) => void;
  let rejectAnswer!: (error: Error) => void;
  const answer = new Promise<URLSearchParams>((resolve, reject) => {
    resolveAnswer = resolve;
    rejectAnswer = reject;
  });
  answer.catch(() => {});

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname !== "/callback") {
      response.writeHead(404).end("Not found");
      return;
    }
    if (url.searchParams.get("state") !== expectedState) {
      sendPage(response, 400, "This answer does not belong to the login the agent started. Go back to the terminal.");
      finish(
        new OAuthLoginError(
          "The browser came back with a different `state` than the agent sent, so the answer was refused. Start the agent again to retry.",
        ),
      );
      return;
    }
    const done = url.searchParams.has("error") ? "The login was not completed." : "Logged in.";
    sendPage(response, 200, `${done} You can close this tab and go back to the terminal.`);
    finish(url.searchParams);
  });

  const timer = setTimeout(() => {
    finish(
      new OAuthLoginError(
        `No answer from the browser within ${Math.round(timeoutMs / 1000)} s. Start the agent again to retry (OAUTH_TIMEOUT_SECONDS changes the wait).`,
      ),
    );
  }, timeoutMs);

  function finish(result: URLSearchParams | Error): void {
    clearTimeout(timer);
    server.close();
    server.closeIdleConnections();
    if (result instanceof Error) {
      rejectAnswer(result);
    } else {
      resolveAnswer(result);
    }
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve());
    });
  } catch (error) {
    clearTimeout(timer);
    const code = (error as NodeJS.ErrnoException).code ?? String(error);
    throw new OAuthLoginError(
      `Could not listen on 127.0.0.1:${port} for the login callback (${code}). Set OAUTH_CALLBACK_PORT to a free port.`,
    );
  }
  // Wrapped in an object: an async function returning a bare promise would
  // wait for it.
  return { answer };
}

function sendPage(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", connection: "close" });
  response.end(`<!doctype html><title>mcp-playground agent</title><p>${message}</p>`);
}

export function openInBrowser(url: URL): void {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url.href]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url.href]]
        : ["xdg-open", [url.href]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

// Values that must never reach the terminal: anyone who sees them can act as
// you (tokens, secrets) or finish your login (code, code_verifier).
const SECRET_KEYS = new Set(["access_token", "refresh_token", "client_secret", "code", "code_verifier", "authorization"]);
const REDACTED = "[redacted]";

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redact);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, SECRET_KEYS.has(key.toLowerCase()) ? REDACTED : redact(item)]),
    );
  }
  return value;
}

// A request body is JSON (registration) or a form (token requests).
export function redactBody(body: string): string {
  try {
    return JSON.stringify(redact(JSON.parse(body)), null, 2);
  } catch {
    return [...new URLSearchParams(body)]
      .map(([key, value]) => `${key}=${SECRET_KEYS.has(key.toLowerCase()) ? REDACTED : value}`)
      .join("&");
  }
}

// For --verbose: prints each HTTP request the transports and the OAuth flow
// make (discovery, registration, token requests, MCP requests) with every
// secret replaced by [redacted]. MCP message bodies are left out here; the
// agent loop prints those itself.
export function loggingFetch(base: FetchLike, log: (line: string) => void): FetchLike {
  return async (url, init) => {
    const lines = [`--- HTTP ${init?.method ?? "GET"} ${String(url)} ---`];
    const authorization = new Headers(init?.headers).get("authorization");
    if (authorization) {
      lines.push(`authorization: ${authorization.split(" ")[0]} ${REDACTED}`);
    }
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : undefined;
    if (body !== undefined && !body.includes('"jsonrpc"')) {
      lines.push(redactBody(body));
    }

    const response = await base(url, init);
    lines.push(`=> ${response.status}`);
    const challenge = response.headers.get("www-authenticate");
    if (challenge) {
      lines.push(`www-authenticate: ${challenge}`);
    }
    if (response.headers.get("content-type")?.includes("application/json")) {
      const text = await response.clone().text();
      if (!text.includes('"jsonrpc"')) {
        lines.push(redactBody(text));
      }
    }
    log(lines.join("\n"));
    return response;
  };
}

import { randomBytes } from "node:crypto";
import type {
  FetchLike,
  OAuthClientInformationContext,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import type { LoginStore } from "./login-store.ts";

// How OAuth fits into MCP, in the order things happen for a server like
// Notion's (the SDK does the protocol steps; this file supplies storage and
// the provider; the host supplies the browser step and the callback):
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
//  5. The browser step. The terminal agent (oauth-terminal.ts) listens on
//     127.0.0.1, prints the URL and waits for the browser to come back to
//     /callback with `code` and `state`. The web agent sends the browser to
//     the URL and gets it back on its own /api/oauth/callback route, in
//     another request, so it keeps the pending login (pendingLogin()) until
//     then.
//  6. Token exchange. finishAuth() checks the `iss` parameter, sends the
//     code plus the PKCE verifier to /token and hands the tokens to
//     saveTokens.
//  7. The agent connects again; every request now carries
//     `Authorization: Bearer <access token>`.
//
// Next start: tokens() returns the stored access token and no browser is
// needed. When the access token has expired the server answers 401 again;
// the SDK then trades the refresh token for a new access token and retries.
// If the refresh token is rejected too, it falls back to step 4.

export class OAuthLoginError extends Error {}

// What a login in progress needs between step 4 and step 6. The terminal
// agent keeps it in memory for those few minutes; the web agent has to carry
// it from the request that started the login to the callback request.
export type PendingLogin = {
  state: string;
  codeVerifier: string;
  discovery?: OAuthDiscoveryState;
};

// Thrown when a server needs a person to log in and the host cannot do that
// right now (the web agent while answering a chat message). Carries what is
// needed to start the login, when the SDK got that far.
export class LoginRequiredError extends Error {
  readonly server: string;
  readonly authorizationUrl: URL | undefined;
  readonly pending: PendingLogin | undefined;

  constructor(server: string, authorizationUrl?: URL, pending?: PendingLogin) {
    super(`"${server}" needs you to log in.`);
    this.server = server;
    this.authorizationUrl = authorizationUrl;
    this.pending = pending;
  }
}

export type OAuthProviderOptions = {
  // Where the authorization server sends the browser back after the login.
  redirectUrl: string;
  // What we tell the authorization server about ourselves when we register.
  clientMetadata: OAuthClientMetadata;
  // A client_id created by hand at the authorization server.
  preRegisteredClientId?: string;
  // A login started earlier (in another request), to finish now.
  pending?: PendingLogin;
  // false: never register a client or start a login, only use what is
  // stored. The web agent's chat and status checks run this way, so that
  // looking at a server does not register a client with it; only the
  // "Connect" button does.
  interactive?: boolean;
};

// The OAuthClientProvider the SDK asks for everything it needs to store or
// decide. Shared by the terminal agent and the web agent; only the login
// store, the redirect URL and the client metadata differ.
export class McpOAuthProvider implements OAuthClientProvider {
  readonly redirectUrl: string;
  readonly clientMetadata: OAuthClientMetadata;
  // Set when the server needs a login and `interactive` is false.
  loginRequired = false;
  private readonly store: LoginStore;
  private readonly preRegisteredClientId: string | undefined;
  private readonly interactive: boolean;
  private verifier: string | undefined;
  private discovery: OAuthDiscoveryState | undefined;
  private sentState: string | undefined;
  private authorizationUrl: URL | undefined;

  constructor(store: LoginStore, options: OAuthProviderOptions) {
    this.store = store;
    this.redirectUrl = options.redirectUrl;
    this.clientMetadata = options.clientMetadata;
    this.preRegisteredClientId = options.preRegisteredClientId;
    this.interactive = options.interactive ?? true;
    this.sentState = options.pending?.state;
    this.verifier = options.pending?.codeVerifier;
    this.discovery = options.pending?.discovery;
  }

  // `state` is a random value sent with the login and expected back on the
  // callback. A callback with any other value was not started by this agent
  // (for example a forged link), so it is refused. The SDK does not check it;
  // the host's callback handler does.
  state(): string {
    this.sentState = randomBytes(16).toString("base64url");
    return this.sentState;
  }

  get expectedState(): string | undefined {
    return this.sentState;
  }

  // Everything the callback needs to finish this login, once the SDK has
  // built the authorization URL.
  pendingLogin(): PendingLogin | undefined {
    if (!this.sentState || !this.verifier) {
      return undefined;
    }
    return { state: this.sentState, codeVerifier: this.verifier, ...(this.discovery ? { discovery: this.discovery } : {}) };
  }

  clientInformation(ctx?: OAuthClientInformationContext): StoredOAuthClientInformation | undefined {
    const info = this.registeredClient(ctx);
    if (!info && !this.interactive) {
      // Without client information the SDK would register now (step 3).
      // Stop here instead: the host reports "needs login".
      this.loginRequired = true;
      throw new OAuthLoginError("A login is needed before this server can be used.");
    }
    return info;
  }

  private registeredClient(ctx?: OAuthClientInformationContext): StoredOAuthClientInformation | undefined {
    const info = this.store.read().clientInformation;
    if (this.preRegisteredClientId) {
      return this.preRegistered(info, ctx);
    }
    // A registration made for another redirect URL (another callback port,
    // another web address) cannot be used: the authorization server only
    // redirects to the URIs registered with it. Returning nothing makes the
    // SDK register again.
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
          "Create a client_id there, or log out to forget the old one (--logout in the terminal agent, Disconnect in the web agent).",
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

  // The SDK calls this instead of opening a browser itself; the host picks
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
  // use it without the verifier, which never reaches the browser.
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

// The terminal agent's provider. A command-line program has no public web
// address, so it listens on the loopback interface for a moment; the OAuth
// rules for native apps (RFC 8252) allow exactly this, and nothing outside
// this computer can reach it. 127.0.0.1 rather than "localhost" so it cannot
// resolve to another interface. A public client: a program on someone's
// laptop cannot keep a secret, so it gets no client_secret
// (token_endpoint_auth_method "none") and PKCE protects the code instead.
export class AgentOAuthProvider extends McpOAuthProvider {
  constructor(store: LoginStore, callbackPort: number, preRegisteredClientId?: string) {
    const redirectUrl = `http://127.0.0.1:${callbackPort}/callback`;
    super(store, {
      redirectUrl,
      preRegisteredClientId,
      clientMetadata: {
        client_name: "mcp-playground agent",
        redirect_uris: [redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        application_type: "native",
      },
    });
  }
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

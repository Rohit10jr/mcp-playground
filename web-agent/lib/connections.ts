import { MemoryLoginStore } from "../../agent/src/login-store.ts";
import {
  connectServer,
  errorMessage,
  httpTransports,
  McpConnections,
  type ConnectedServer,
  type CreateTransport,
  type OAuthHandler,
  type ServerFailure,
} from "../../agent/src/mcp.ts";
import { LoginRequiredError, McpOAuthProvider, type PendingLogin } from "../../agent/src/oauth.ts";
import type { ServerConfig } from "../../agent/src/servers.ts";
import { needsConfirmation } from "../../agent/src/confirm.ts";
import { readLogin, writeLogin } from "./oauth-cookies";
import { redirectUri } from "./origin";
import type { Settings } from "./settings";

// Every MCP request (and every OAuth request the SDK makes) gets its own
// time limit, so a server that does not answer cannot use up the function's
// whole time on Vercel.
export const MCP_REQUEST_TIMEOUT_MS = 15_000;

type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export function timeoutFetch(timeoutMs = MCP_REQUEST_TIMEOUT_MS, base: Fetch = fetch): Fetch {
  return (input, init) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return base(input, { ...init, signal });
  };
}

export function defaultTransports(): CreateTransport {
  return httpTransports(timeoutFetch());
}

// What the web agent tells an authorization server about itself when it
// registers (Dynamic Client Registration). Like the terminal agent it is a
// public client: no client_secret, PKCE protects the code. Its redirect URI
// is a route of this app instead of a port on 127.0.0.1.
export function webClientMetadata(redirectUrl: string) {
  return {
    client_name: "mcp-playground web agent",
    redirect_uris: [redirectUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    application_type: "web",
  };
}

// One login store per server, read from its encrypted cookie for this
// request. The SDK reads and updates it while connecting (a refresh writes
// new tokens); storeCookies() turns the changes into Set-Cookie headers.
export async function loadStores(
  servers: ServerConfig[],
  cookies: Map<string, string>,
  secret: string,
): Promise<Map<string, MemoryLoginStore>> {
  const stores = new Map<string, MemoryLoginStore>();
  for (const server of servers) {
    stores.set(server.name, new MemoryLoginStore(server.url, await readLogin(cookies, server.name, server.url, secret)));
  }
  return stores;
}

export async function storeCookies(
  stores: Map<string, MemoryLoginStore>,
  cookies: Map<string, string>,
  secret: string,
  secure: boolean,
): Promise<string[]> {
  const headers: string[] = [];
  for (const [server, store] of stores) {
    if (store.changed) {
      headers.push(...(await writeLogin(cookies, server, store.snapshot(), secret, secure)));
      store.changed = false;
    }
  }
  return headers;
}

export type WebOAuthOptions = {
  stores: Map<string, MemoryLoginStore>;
  origin: string;
  // true only for the "Connect" button: register a client and build the
  // authorization URL. Chat and status requests only use stored logins.
  interactive: boolean;
  pending?: PendingLogin;
};

// The web agent's OAuthHandler. A function cannot wait for a person to log
// in, so `login` never waits: it throws LoginRequiredError, which carries
// the authorization URL and the pending login when the SDK built one.
export function webOAuth({ stores, origin, interactive, pending }: WebOAuthOptions): OAuthHandler & {
  provider(config: ServerConfig): McpOAuthProvider;
} {
  const redirectUrl = redirectUri(origin);
  return {
    provider: (config) =>
      new McpOAuthProvider(stores.get(config.name) ?? new MemoryLoginStore(config.url), {
        redirectUrl,
        clientMetadata: webClientMetadata(redirectUrl),
        interactive,
        ...(config.oauthClientId ? { preRegisteredClientId: config.oauthClientId } : {}),
        ...(pending ? { pending } : {}),
      }),
    login: async (config, provider, _transport, authorizationUrl) => {
      throw new LoginRequiredError(config.name, authorizationUrl, provider.pendingLogin());
    },
  };
}

export type ToolInfo = { name: string; confirm: boolean };

export type ServerStatus =
  | { name: string; state: "connected"; url: string; loggedIn: boolean; tools: ToolInfo[]; warnings: string[] }
  | { name: string; state: "needs_login"; url: string }
  | { name: string; state: "unreachable"; url: string; message: string }
  | { name: string; state: "not_configured"; variable: string };

export type OpenedConnections = {
  mcp: McpConnections | undefined;
  statuses: ServerStatus[];
  stores: Map<string, MemoryLoginStore>;
};

// Connects to every configured server for this one request; nothing is
// kept between requests (a serverless function may not live to see the
// next one). A server that cannot be used is reported, not fatal.
export async function openConnections(
  settings: Settings,
  cookies: Map<string, string>,
  origin: string,
  createTransport: CreateTransport = defaultTransports(),
): Promise<OpenedConnections> {
  const stores = await loadStores(settings.servers, cookies, settings.sessionSecret);
  const oauth = webOAuth({ stores, origin, interactive: false });
  const results = await Promise.all(
    settings.servers.map(async (config) => {
      try {
        return { config, server: await connectServer(config, { createTransport, oauth }) };
      } catch (error) {
        return { config, error };
      }
    }),
  );

  const servers: ConnectedServer[] = [];
  const failures: ServerFailure[] = [];
  const statuses: ServerStatus[] = [];
  for (const result of results) {
    const { name, url } = result.config;
    if (result.server) {
      servers.push(result.server);
      statuses.push({
        name,
        state: "connected",
        url,
        loggedIn: result.server.loggedIn === true,
        tools: result.server.tools.map(({ name: tool, tool: definition }) => ({
          name: tool,
          confirm: needsConfirmation(definition.annotations),
        })),
        warnings: result.server.warnings,
      });
    } else if (result.error instanceof LoginRequiredError) {
      failures.push({ name, message: result.error.message, loginRequired: true });
      statuses.push({ name, state: "needs_login", url });
    } else {
      const message = errorMessage(result.error);
      failures.push({ name, message });
      statuses.push({ name, state: "unreachable", url, message });
    }
  }
  for (const { name, urlVar } of settings.unconfigured) {
    statuses.push({ name, state: "not_configured", variable: urlVar });
  }
  let mcp: McpConnections | undefined;
  try {
    mcp = servers.length > 0 ? new McpConnections(servers, failures) : undefined;
  } catch (error) {
    await Promise.allSettled(servers.map(({ client }) => client.close()));
    throw error;
  }
  return { mcp, statuses, stores };
}

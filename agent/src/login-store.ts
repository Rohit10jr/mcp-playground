import type { StoredOAuthClientInformation, StoredOAuthTokens } from "@modelcontextprotocol/client";

// What is kept for one OAuth-protected server, so the next connection needs
// no new login:
// - clientInformation: the client_id the authorization server gave us when we
//   registered (Dynamic Client Registration). Registering again on every start
//   would work but leaves a pile of unused clients on the server.
// - tokens: the access token (sent with every MCP request) and the refresh
//   token (traded for a new access token when the old one expires).
// The PKCE verifier and `state` are not part of it: they only matter during
// one login (see oauth.ts).
export type StoredLogin = {
  serverUrl: string;
  clientInformation?: StoredOAuthClientInformation;
  tokens?: StoredOAuthTokens;
};

// Where the host keeps that login. The OAuth provider only needs these three
// operations, so where the data lives is the host's choice: the terminal
// agent writes a file per server (token-store.ts); the web agent keeps it in
// an encrypted cookie, read into a MemoryLoginStore for one request.
export interface LoginStore {
  read(): StoredLogin;
  update(change: Partial<Omit<StoredLogin, "serverUrl">>): void;
  delete(): void;
}

// Applies a change to a stored login. A login stored for another URL (the
// server's URL was changed in the config) belongs to another server and is
// dropped.
export function mergeLogin(
  current: StoredLogin | undefined,
  serverUrl: string,
  change: Partial<Omit<StoredLogin, "serverUrl">>,
): StoredLogin {
  const base = current?.serverUrl === serverUrl ? current : { serverUrl };
  const next: StoredLogin = { ...base, ...change, serverUrl };
  for (const key of ["clientInformation", "tokens"] as const) {
    if (next[key] === undefined) {
      delete next[key];
    }
  }
  return next;
}

// Keeps the login in memory. `changed` tells the host whether it has to
// write the login back (for the web agent: set the cookie again).
export class MemoryLoginStore implements LoginStore {
  private readonly serverUrl: string;
  private login: StoredLogin | undefined;
  changed = false;

  constructor(serverUrl: string, initial?: StoredLogin) {
    this.serverUrl = serverUrl;
    this.login = initial?.serverUrl === serverUrl ? initial : undefined;
  }

  read(): StoredLogin {
    return this.login ?? { serverUrl: this.serverUrl };
  }

  update(change: Partial<Omit<StoredLogin, "serverUrl">>): void {
    this.login = mergeLogin(this.login, this.serverUrl, change);
    this.changed = true;
  }

  delete(): void {
    this.login = undefined;
    this.changed = true;
  }

  // The login to store, or undefined when there is nothing left to keep.
  snapshot(): StoredLogin | undefined {
    const login = this.login;
    return login && (login.clientInformation || login.tokens) ? login : undefined;
  }
}

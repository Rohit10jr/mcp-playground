import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { OAuthError, type StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { OAuthSettings } from "./config.ts";
import type { OAuthHandler } from "./mcp.ts";
import { AgentOAuthProvider, OAuthLoginError, type McpOAuthProvider } from "./oauth.ts";
import { TokenStore } from "./token-store.ts";

// The terminal agent's side of OAuth: logins stored in files, and the
// browser step done with a one-shot listener on 127.0.0.1. Everything that
// needs a long-lived process, a local port or the disk is here, so the
// shared core (oauth.ts, mcp.ts) can also run in a serverless web app.

export type LoginOptions = {
  callbackPort: number;
  timeoutMs: number;
  // Best effort only; printing the URL is the reliable path.
  openBrowser: (url: URL) => void | Promise<void>;
  log: (line: string) => void;
};

export type TerminalOAuthOptions = OAuthSettings & Omit<LoginOptions, "callbackPort" | "timeoutMs">;

// What connectServers needs for servers with `auth: "oauth"`: a provider per
// server, backed by <tokensDir>/<server>.json, and a login that waits for
// the browser while the person at the keyboard logs in.
export function terminalOAuth(options: TerminalOAuthOptions): OAuthHandler {
  return {
    provider: (config) =>
      new AgentOAuthProvider(new TokenStore(options.tokensDir, config.name, config.url), options.callbackPort, config.oauthClientId),
    login: async (config, provider, transport, authorizationUrl) => {
      if (!authorizationUrl) {
        throw new OAuthLoginError("The server asked for a login but gave no authorization URL.");
      }
      await logInWithBrowser(config.name, provider, transport, authorizationUrl, options);
    },
  };
}

// Step 5 and 6: the person logs in in the browser, the browser comes back to
// our local listener, and the code is exchanged for tokens.
export async function logInWithBrowser(
  serverName: string,
  provider: McpOAuthProvider,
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


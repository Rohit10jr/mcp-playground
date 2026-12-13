import { fileURLToPath } from "node:url";

export type ServerConfig = {
  name: string;
  url: string;
  // "oauth": the agent is ready to log in (see oauth.ts). It sends a token
  // when it has one and starts the browser login only when the server
  // answers 401, so an open server simply works. "none": never log in.
  auth: "none" | "oauth";
  // A client_id created by hand at the authorization server, for identity
  // providers without Dynamic Client Registration. Unset: register.
  oauthClientId?: string;
  // Tool names to offer the model; undefined means every tool.
  allowedTools?: string[];
  // Shown when the server cannot be reached, e.g. how to start it.
  hint?: string;
};

export type OAuthSettings = {
  // Where logins are stored, one JSON file per server.
  tokensDir: string;
  // The local port the browser is sent back to after the login.
  callbackPort: number;
  // How long to wait for the browser login before skipping the server.
  timeoutMs: number;
};

export type Config = {
  groqApiKey: string | undefined;
  model: string;
  servers: ServerConfig[];
  oauth: OAuthSettings;
  verbose: boolean;
};

export const DEFAULT_MODEL = "openai/gpt-oss-20b";
export const DEFAULT_BLOG_MCP_URL = "http://localhost:3000/api/mcp";
export const DEFAULT_CALLBACK_PORT = 8765;
export const DEFAULT_LOGIN_TIMEOUT_SECONDS = 300;
export const TOKENS_DIR = fileURLToPath(new URL("../.tokens", import.meta.url));

// Every MCP server the agent knows. A server is used when its URL variable is
// set or it has a default URL; adding a server is one more entry here.
const KNOWN_SERVERS: {
  name: string;
  urlVar: string;
  defaultUrl?: string;
  toolsVar: string;
  clientIdVar?: string;
  auth: ServerConfig["auth"];
  hint?: string;
}[] = [
  {
    name: "blog",
    urlVar: "BLOG_MCP_URL",
    defaultUrl: DEFAULT_BLOG_MCP_URL,
    toolsVar: "BLOG_TOOLS",
    clientIdVar: "BLOG_OAUTH_CLIENT_ID",
    // The blog may or may not require a login (MCP_AUTH_ISSUER on the blog
    // decides); the agent finds out from the first 401.
    auth: "oauth",
    hint: "Is the blog running? Start it with `npm run dev` in blog/.",
  },
  {
    name: "notion",
    urlVar: "NOTION_MCP_URL",
    toolsVar: "NOTION_TOOLS",
    auth: "oauth",
  },
];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const servers: ServerConfig[] = [];
  for (const known of KNOWN_SERVERS) {
    const url = env[known.urlVar] || known.defaultUrl;
    if (!url) {
      continue;
    }
    const allowedTools = parseToolList(env[known.toolsVar]);
    const oauthClientId = known.clientIdVar ? env[known.clientIdVar]?.trim() : undefined;
    servers.push({
      name: known.name,
      url,
      auth: known.auth,
      ...(oauthClientId ? { oauthClientId } : {}),
      ...(allowedTools ? { allowedTools } : {}),
      ...(known.hint ? { hint: known.hint } : {}),
    });
  }

  return {
    groqApiKey: env.GROQ_API_KEY || undefined,
    model: env.GROQ_MODEL || DEFAULT_MODEL,
    servers,
    oauth: {
      tokensDir: TOKENS_DIR,
      callbackPort: positiveInteger(env.OAUTH_CALLBACK_PORT, "OAUTH_CALLBACK_PORT") ?? DEFAULT_CALLBACK_PORT,
      timeoutMs:
        (positiveInteger(env.OAUTH_TIMEOUT_SECONDS, "OAUTH_TIMEOUT_SECONDS") ?? DEFAULT_LOGIN_TIMEOUT_SECONDS) * 1000,
    },
    verbose: env.AGENT_VERBOSE === "1",
  };
}

// "search, fetch" -> ["search", "fetch"]; unset or empty -> undefined (all tools).
export function parseToolList(value: string | undefined): string[] | undefined {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return names.length > 0 ? names : undefined;
}

function positiveInteger(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`${name} must be a positive whole number, got "${value}".`);
  }
  return number;
}

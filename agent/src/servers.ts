// The MCP servers the agents know and how the environment configures them.
// Shared by the terminal agent (config.ts) and the web agent; it reads only
// the variables it is given, never the disk.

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

export const DEFAULT_MODEL = "openai/gpt-oss-20b";
export const DEFAULT_BLOG_MCP_URL = "http://localhost:3000/api/mcp";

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
    clientIdVar: "NOTION_OAUTH_CLIENT_ID",
    auth: "oauth",
  },
];

// Every server the agents know, configured or not, with the variable that
// turns it on (the web agent lists the ones that are not configured).
export function knownServers(): { name: string; urlVar: string }[] {
  return KNOWN_SERVERS.map(({ name, urlVar }) => ({ name, urlVar }));
}

export function loadServers(env: Record<string, string | undefined>): ServerConfig[] {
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

  return servers;
}

// "search, fetch" -> ["search", "fetch"]; unset or empty -> undefined (all tools).
export function parseToolList(value: string | undefined): string[] | undefined {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return names.length > 0 ? names : undefined;
}

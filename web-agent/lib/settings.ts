import { DEFAULT_MODEL, knownServers, loadServers, type ServerConfig } from "../../agent/src/servers.ts";

export type Settings = {
  password: string;
  sessionSecret: string;
  groqApiKey: string | undefined;
  model: string;
  // The MCP servers to use, read exactly as the terminal agent reads them
  // (BLOG_MCP_URL, NOTION_MCP_URL, the *_TOOLS allow-lists, *_OAUTH_CLIENT_ID).
  servers: ServerConfig[];
  // Known servers that are not configured, with the variable that would turn
  // them on.
  unconfigured: { name: string; urlVar: string }[];
  // The app's public origin (WEB_AGENT_URL), when set.
  appOrigin: string | undefined;
  production: boolean;
};

export type SettingsResult = { ok: true; settings: Settings } | { ok: false; problems: string[] };

export const MIN_PASSWORD_LENGTH = 8;
export const MIN_SECRET_LENGTH = 32;

type Env = Record<string, string | undefined>;

// Reads the environment. Without a password and a long enough session
// secret the app refuses to serve the chat and the API (it never runs open):
// the result lists what is wrong so the setup page can say it.
export function readSettings(env: Env = process.env): SettingsResult {
  const problems: string[] = [];
  const password = env.WEB_AGENT_PASSWORD ?? "";
  const sessionSecret = env.SESSION_SECRET ?? "";
  if (password === "") {
    problems.push("WEB_AGENT_PASSWORD is not set.");
  } else if (password.length < MIN_PASSWORD_LENGTH) {
    problems.push(`WEB_AGENT_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
  }
  if (sessionSecret === "") {
    problems.push("SESSION_SECRET is not set.");
  } else if (sessionSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters long.`);
  }
  let appOrigin: string | undefined;
  const appUrl = env.WEB_AGENT_URL?.trim();
  if (appUrl) {
    try {
      const url = new URL(appUrl);
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error("not http");
      }
      appOrigin = url.origin;
    } catch {
      problems.push(`WEB_AGENT_URL must be an http(s) URL such as https://your-app.vercel.app, got "${appUrl}".`);
    }
  }
  if (problems.length > 0) {
    return { ok: false, problems };
  }

  const servers = loadServers(env);
  const configured = new Set(servers.map(({ name }) => name));
  return {
    ok: true,
    settings: {
      password,
      sessionSecret,
      groqApiKey: env.GROQ_API_KEY || undefined,
      model: env.GROQ_MODEL || DEFAULT_MODEL,
      servers,
      unconfigured: knownServers().filter(({ name }) => !configured.has(name)),
      appOrigin,
      production: env.NODE_ENV === "production",
    },
  };
}

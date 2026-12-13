import { fileURLToPath } from "node:url";
import { DEFAULT_MODEL, loadServers, type ServerConfig } from "./servers.ts";

export { DEFAULT_BLOG_MCP_URL, DEFAULT_MODEL, parseToolList, type ServerConfig } from "./servers.ts";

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

export const DEFAULT_CALLBACK_PORT = 8765;
export const DEFAULT_LOGIN_TIMEOUT_SECONDS = 300;
export const TOKENS_DIR = fileURLToPath(new URL("../.tokens", import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    groqApiKey: env.GROQ_API_KEY || undefined,
    model: env.GROQ_MODEL || DEFAULT_MODEL,
    servers: loadServers(env),
    oauth: {
      tokensDir: TOKENS_DIR,
      callbackPort: positiveInteger(env.OAUTH_CALLBACK_PORT, "OAUTH_CALLBACK_PORT") ?? DEFAULT_CALLBACK_PORT,
      timeoutMs:
        (positiveInteger(env.OAUTH_TIMEOUT_SECONDS, "OAUTH_TIMEOUT_SECONDS") ?? DEFAULT_LOGIN_TIMEOUT_SECONDS) * 1000,
    },
    verbose: env.AGENT_VERBOSE === "1",
  };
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

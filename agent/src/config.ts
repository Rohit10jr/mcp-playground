export type ServerConfig = {
  name: string;
  url: string;
  // Shown when the server cannot be reached, e.g. how to start it.
  hint?: string;
};

export type Config = {
  groqApiKey: string | undefined;
  model: string;
  servers: ServerConfig[];
  verbose: boolean;
};

export const DEFAULT_MODEL = "openai/gpt-oss-20b";
export const DEFAULT_BLOG_MCP_URL = "http://localhost:3000/api/mcp";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    groqApiKey: env.GROQ_API_KEY || undefined,
    model: env.GROQ_MODEL || DEFAULT_MODEL,
    // A list, so another MCP server is one more entry here.
    servers: [
      {
        name: "blog",
        url: env.BLOG_MCP_URL || DEFAULT_BLOG_MCP_URL,
        hint: "Is the blog running? Start it with `npm run dev` in blog/.",
      },
    ],
    verbose: env.AGENT_VERBOSE === "1",
  };
}

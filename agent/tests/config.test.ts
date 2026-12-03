import { describe, expect, it } from "vitest";
import { DEFAULT_BLOG_MCP_URL, loadConfig, parseToolList, TOKENS_DIR } from "../src/config.ts";

describe("loadConfig", () => {
  it("uses the blog alone by default", () => {
    const config = loadConfig({});
    expect(config.servers).toEqual([
      { name: "blog", url: DEFAULT_BLOG_MCP_URL, auth: "oauth", hint: expect.any(String) },
    ]);
    expect(config.oauth).toEqual({ tokensDir: TOKENS_DIR, callbackPort: 8765, timeoutMs: 300_000 });
  });

  it("adds Notion, with OAuth, only when NOTION_MCP_URL is set", () => {
    const config = loadConfig({ NOTION_MCP_URL: "https://mcp.notion.com/mcp" });
    expect(config.servers.map(({ name, auth }) => `${name}:${auth}`)).toEqual(["blog:oauth", "notion:oauth"]);
    expect(config.servers[1].url).toBe("https://mcp.notion.com/mcp");
  });

  it("reads each server's tool allow-list", () => {
    const config = loadConfig({ NOTION_MCP_URL: "https://mcp.notion.com/mcp", NOTION_TOOLS: "search, fetch", BLOG_TOOLS: "" });
    expect(config.servers[0].allowedTools).toBeUndefined();
    expect(config.servers[1].allowedTools).toEqual(["search", "fetch"]);
  });

  it("reads a pre-registered OAuth client_id for the blog", () => {
    expect(loadConfig({ BLOG_OAUTH_CLIENT_ID: " blog-agent " }).servers[0].oauthClientId).toBe("blog-agent");
    expect(loadConfig({ BLOG_OAUTH_CLIENT_ID: "" }).servers[0]).not.toHaveProperty("oauthClientId");
  });

  it("reads the callback port and login timeout", () => {
    const config = loadConfig({ OAUTH_CALLBACK_PORT: "9000", OAUTH_TIMEOUT_SECONDS: "20" });
    expect(config.oauth.callbackPort).toBe(9000);
    expect(config.oauth.timeoutMs).toBe(20_000);
  });

  it("rejects a port that is not a positive whole number", () => {
    expect(() => loadConfig({ OAUTH_CALLBACK_PORT: "abc" })).toThrow('OAUTH_CALLBACK_PORT must be a positive whole number, got "abc".');
  });

  it("keeps tokens in agent/.tokens", () => {
    expect(TOKENS_DIR.replaceAll("\\", "/")).toMatch(/\/agent\/\.tokens$/);
  });
});

describe("parseToolList", () => {
  it("splits on commas and drops blanks", () => {
    expect(parseToolList(" a, b ,,c ")).toEqual(["a", "b", "c"]);
  });

  it("treats unset or empty as no allow-list", () => {
    expect(parseToolList(undefined)).toBeUndefined();
    expect(parseToolList(" , ")).toBeUndefined();
  });
});

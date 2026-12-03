import { describe, expect, it } from "vitest";
import { knownServers, loadServers } from "../src/servers.ts";

describe("servers", () => {
  it("lists every known server with the variable that turns it on", () => {
    expect(knownServers()).toEqual([
      { name: "blog", urlVar: "BLOG_MCP_URL" },
      { name: "notion", urlVar: "NOTION_MCP_URL" },
    ]);
  });

  it("reads a pre-registered OAuth client_id for Notion", () => {
    const [, notion] = loadServers({ NOTION_MCP_URL: "https://mcp.notion.com/mcp", NOTION_OAUTH_CLIENT_ID: "notion-client" });
    expect(notion.oauthClientId).toBe("notion-client");
  });
});

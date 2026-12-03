import { describe, expect, it } from "vitest";
import { readSettings } from "@/lib/settings";

const SECRET = "s".repeat(32);

describe("readSettings", () => {
  it("refuses to run without a password and a session secret", () => {
    expect(readSettings({})).toEqual({
      ok: false,
      problems: ["WEB_AGENT_PASSWORD is not set.", "SESSION_SECRET is not set."],
    });
  });

  it("refuses a short password or secret", () => {
    const result = readSettings({ WEB_AGENT_PASSWORD: "short", SESSION_SECRET: "too-short" });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems).toEqual([
      "WEB_AGENT_PASSWORD must be at least 8 characters long.",
      "SESSION_SECRET must be at least 32 characters long.",
    ]);
  });

  it("refuses a WEB_AGENT_URL that is not an http(s) URL", () => {
    const result = readSettings({ WEB_AGENT_PASSWORD: "password1", SESSION_SECRET: SECRET, WEB_AGENT_URL: "ftp://x" });
    expect(!result.ok && result.problems[0]).toContain("WEB_AGENT_URL must be an http(s) URL");
  });

  it("reads the servers like the terminal agent, and lists the ones not configured", () => {
    const result = readSettings({
      WEB_AGENT_PASSWORD: "password1",
      SESSION_SECRET: SECRET,
      BLOG_TOOLS: "list_posts,create_post",
      WEB_AGENT_URL: "https://agent.example.com/some/path",
      NODE_ENV: "production",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.settings.servers).toEqual([
      expect.objectContaining({ name: "blog", url: "http://localhost:3000/api/mcp", allowedTools: ["list_posts", "create_post"] }),
    ]);
    expect(result.settings.unconfigured).toEqual([{ name: "notion", urlVar: "NOTION_MCP_URL" }]);
    expect(result.settings.appOrigin).toBe("https://agent.example.com");
    expect(result.settings.model).toBe("openai/gpt-oss-20b");
    expect(result.settings.groqApiKey).toBeUndefined();
    expect(result.settings.production).toBe(true);
  });
});

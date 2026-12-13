import { createMcpHandler } from "mcp-handler";
import { beforeEach, describe, expect, it } from "vitest";
import { registerPostPrompts } from "@/lib/mcp/prompts";
import { mcpRequest, type McpHandler } from "./mcp-request";

describe("MCP prompts", () => {
  let handler: McpHandler;

  beforeEach(() => {
    handler = createMcpHandler((server) => registerPostPrompts(server), {
      serverInfo: { name: "blog", version: "0.1.0" },
    });
  });

  it("lists draft_post with its arguments", async () => {
    const response = await mcpRequest(handler, "prompts/list");

    expect(response.error).toBeUndefined();
    expect(response.result?.prompts).toEqual([
      {
        name: "draft_post",
        title: "Draft a blog post",
        description: "Ask the model to write a blog post on a topic, in an optional tone, and save it with create_post.",
        arguments: [
          { name: "topic", description: "What the post should be about", required: true },
          {
            name: "tone",
            description: "How it should sound, for example friendly, formal or playful",
            required: false,
          },
        ],
      },
    ]);
  });

  it("returns one user message asking for a draft saved with create_post", async () => {
    const response = await mcpRequest(handler, "prompts/get", {
      name: "draft_post",
      arguments: { topic: "MCP resources" },
    });

    expect(response.error).toBeUndefined();
    const messages = response.result?.messages as { role: string; content: { type: string; text: string } }[];
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    expect(messages[0].content.type).toBe("text");
    expect(messages[0].content.text).toContain("Draft a blog post about: MCP resources");
    expect(messages[0].content.text).toContain("create_post");
    expect(messages[0].content.text).not.toContain("tone");
  });

  it("adds the tone when given", async () => {
    const response = await mcpRequest(handler, "prompts/get", {
      name: "draft_post",
      arguments: { topic: "MCP resources", tone: "playful" },
    });

    const [message] = response.result?.messages as { content: { text: string } }[];
    expect(message.content.text).toContain("Write it in a playful tone.");
  });

  it("rejects a missing topic with an invalid-params protocol error", async () => {
    const response = await mcpRequest(handler, "prompts/get", { name: "draft_post", arguments: { tone: "formal" } });

    expect(response.result).toBeUndefined();
    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toContain("topic");
  });

  it("rejects an unknown prompt name", async () => {
    const response = await mcpRequest(handler, "prompts/get", { name: "no_such_prompt", arguments: {} });

    expect(response.error?.code).toBe(-32602);
  });
});

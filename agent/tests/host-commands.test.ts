import { afterEach, describe, expect, it } from "vitest";
import { parseCommand, type Command } from "../src/commands.ts";
import { promptMessages, resourceText, runCommand } from "../src/host-commands.ts";
import type { Message } from "../src/llm.ts";
import { newConversation } from "../src/loop.ts";
import { connectServers, type McpConnections } from "../src/mcp.ts";
import { createPostsServer, inProcessServers } from "./test-server.ts";

let mcp: McpConnections | undefined;

afterEach(async () => {
  await mcp?.close();
  mcp = undefined;
});

async function setup(withToolsOnlyServer = false) {
  const { configs, createTransport } = inProcessServers({
    blog: () => createPostsServer([{ id: "1", title: "Hello" }]),
    ...(withToolsOnlyServer ? { tools: () => createPostsServer([], "tools", { toolsOnly: true }) } : {}),
  });
  mcp = await connectServers(configs, { createTransport });
  const history = newConversation(["blog"]);
  const run = (line: string) => runCommand(parseCommand(line) as Exclude<Command, { type: "exit" }>, mcp!, history);
  return { history, run };
}

describe("runCommand", () => {
  it("/help lists the commands", async () => {
    const { run } = await setup();

    const { lines } = await run("/help");

    for (const command of ["/tools", "/resources", "/read", "/prompts", "/prompt", "/help", "/exit"]) {
      expect(lines.join("\n")).toContain(command);
    }
  });

  it("/resources lists resources and templates, and skips a server without resources", async () => {
    const { run } = await setup(true);

    const { lines, turn } = await run("/resources");

    expect(lines).toEqual([
      "  blog: 1 resource",
      "    blog://posts/1  Hello  (text/markdown)",
      "  blog: 1 URI template (fill in the {...} part and /read it)",
      "    blog://posts/{id}  Blog post: One post as Markdown.",
      "  tools: does not offer resources",
    ]);
    expect(turn).toBeUndefined();
  });

  it("/read adds the resource text to the conversation and shows its size", async () => {
    const { run, history } = await setup();
    const before = history.length;

    const { lines, turn } = await run("/read blog://posts/1");

    expect(lines).toEqual([
      'Added blog://posts/1 from "blog" to the conversation: ~6 tokens (21 chars; approximate, chars/4).',
      "It is sent with your next message.",
    ]);
    expect(turn).toBeUndefined();
    expect(history).toHaveLength(before + 1);
    expect(history.at(-1)).toEqual({
      role: "user",
      content: "Context from the resource blog://posts/1 (text/markdown):\n\n# Hello\n\nAbout Hello.",
    });
  });

  it("/read of an unknown post explains it and leaves the conversation alone", async () => {
    const { run, history } = await setup();
    const before = history.length;

    const { lines } = await run("/read blog://posts/9");

    expect(lines).toEqual(['"blog" has no resource blog://posts/9: Post 9 not found']);
    expect(history).toHaveLength(before);
  });

  it("/read says so when no server offers resources", async () => {
    const { configs, createTransport } = inProcessServers({
      tools: () => createPostsServer([], "tools", { toolsOnly: true }),
    });
    mcp = await connectServers(configs, { createTransport });

    const { lines } = await runCommand({ type: "read", uri: "blog://posts/1" }, mcp, []);

    expect(lines).toEqual(["No connected server offers resources."]);
  });

  it("/prompts lists prompts with their arguments, and skips a server without prompts", async () => {
    const { run } = await setup(true);

    const { lines } = await run("/prompts");

    expect(lines).toEqual([
      "  blog__draft_post  Draft a blog post: Write a post on a topic and save it.",
      "    topic (required)  What the post is about",
      "    tone              How it should sound",
      "  tools: does not offer prompts",
    ]);
  });

  it("/prompt returns the server's messages as the turn to run", async () => {
    const { run, history } = await setup();
    const before = history.length;

    const { lines, turn } = await run('/prompt blog__draft_post topic="MCP prompts" tone=calm');

    const text = "Draft a post about MCP prompts in a calm tone, then save it.";
    expect(turn).toEqual([{ role: "user", content: text }]);
    expect(lines).toEqual([`Prompt blog__draft_post from "blog", sent as your message:`, `  user: ${text}`]);
    expect(history).toHaveLength(before);
  });

  it("/prompt with a missing required argument gives a clear message and no turn", async () => {
    const { run } = await setup();

    const { lines, turn } = await run("/prompt draft_post tone=calm");

    expect(turn).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^"blog" could not give the prompt blog__draft_post: .*topic/);
  });

  it("an invalid command only prints its message", async () => {
    const { run } = await setup();

    expect(await run("/nope")).toEqual({ lines: ["Unknown command /nope. Type /help for the list."] });
  });
});

describe("promptMessages", () => {
  it("keeps text and roles, uses embedded resource text and names other content", () => {
    const messages: Message[] = promptMessages({
      messages: [
        { role: "user", content: { type: "resource", resource: { uri: "doc://a", text: "A text" } } },
        { role: "user", content: { type: "image", data: "AAAA", mimeType: "image/png" } },
        { role: "assistant", content: { type: "text", text: "Sure:" } },
      ],
    });

    expect(messages).toEqual([
      { role: "user", content: "Resource doc://a:\n\nA text" },
      { role: "user", content: "[image content]" },
      { role: "assistant", content: "Sure:" },
    ]);
  });
});

describe("resourceText", () => {
  it("joins text items and counts the binary ones it skips", () => {
    expect(
      resourceText({
        contents: [
          { uri: "x://1", text: "one" },
          { uri: "x://1", blob: "AAAA" },
          { uri: "x://1", text: "two" },
        ],
      }),
    ).toEqual({ text: "one\n\ntwo", skipped: 1 });
  });
});

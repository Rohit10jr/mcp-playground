import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import type { AssistantMessage, Llm, Message, ToolCall } from "../src/llm.ts";
import { MAX_STEPS, newConversation, runTurn, systemPrompt, type LoopEvent } from "../src/loop.ts";
import { connectServers, type McpConnections } from "../src/mcp.ts";
import type { FunctionTool } from "../src/tools.ts";
import { createPostsServer, inProcessServers, type Post } from "./test-server.ts";

// A stand-in for Groq: returns scripted replies in order and records every
// request it received (copied, since the loop keeps extending the history).
class ScriptedLlm implements Llm {
  readonly requests: { messages: Message[]; tools: FunctionTool[] }[] = [];
  private readonly replies: AssistantMessage[];

  constructor(replies: AssistantMessage[]) {
    this.replies = replies;
  }

  async complete(messages: Message[], tools: FunctionTool[]): Promise<AssistantMessage> {
    this.requests.push({ messages: structuredClone(messages), tools });
    const reply = this.replies.shift();
    if (!reply) {
      throw new Error("ScriptedLlm ran out of replies");
    }
    return reply;
  }
}

let nextId = 1;
function call(name: string, args: string | Record<string, unknown>): ToolCall {
  const id = `call_${nextId++}`;
  return { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } };
}
const toolCalls = (...calls: ToolCall[]): AssistantMessage => ({ role: "assistant", content: null, tool_calls: calls });
const answer = (text: string): AssistantMessage => ({ role: "assistant", content: text });

let mcp: McpConnections | undefined;
let posts: Post[];

afterEach(async () => {
  await mcp?.close();
  mcp = undefined;
});

async function setup(replies: AssistantMessage[], answers: boolean[] = []) {
  posts = [
    { id: "p1", title: "First" },
    { id: "p2", title: "Second" },
  ];
  const { configs, createTransport } = inProcessServers({ blog: () => createPostsServer(posts) });
  mcp = await connectServers(configs, { createTransport });
  const llm = new ScriptedLlm(replies);
  const questions: string[] = [];
  const events: LoopEvent[] = [];
  const deps = {
    llm,
    mcp,
    confirm: async (question: string) => {
      questions.push(question);
      return answers.shift() ?? false;
    },
    onEvent: (event: LoopEvent) => events.push(event),
  };
  return { llm, deps, questions, events, history: newConversation(["blog"]) };
}

const lastMessage = (messages: Message[]) => messages[messages.length - 1];

describe("runTurn", () => {
  it("returns a plain answer when the model calls no tools", async () => {
    const { llm, deps, history } = await setup([answer("Hello!")]);

    expect(await runTurn(history, "hi", deps)).toBe("Hello!");
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0].messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(llm.requests[0].tools.map((t) => t.function.name)).toEqual(["blog__list_posts", "blog__delete_post"]);
    expect(history.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
  });

  it("takes the turn as messages, as a /prompt gives them", async () => {
    const { llm, deps, history } = await setup([answer("Drafted.")]);
    const turn: Message[] = [
      { role: "user", content: "Draft a post about MCP." },
      { role: "assistant", content: "Title:" },
    ];

    expect(await runTurn(history, turn, deps)).toBe("Drafted.");
    expect(llm.requests[0].messages.slice(1)).toEqual(turn);
  });

  it("runs one tool call, sends the result back and returns the answer", async () => {
    const list = call("blog__list_posts", {});
    const { llm, deps, questions, events, history } = await setup([toolCalls(list), answer("You have 2 posts.")]);

    expect(await runTurn(history, "list my posts", deps)).toBe("You have 2 posts.");
    expect(questions).toEqual([]);
    expect(lastMessage(llm.requests[1].messages)).toEqual({
      role: "tool",
      tool_call_id: list.id,
      content: JSON.stringify(posts),
    });
    expect(events.filter((e) => e.type === "tool_call")).toEqual([
      { type: "tool_call", server: "blog", name: "blog__list_posts", tool: "list_posts", args: {} },
    ]);
  });

  it("keeps going through two rounds of tool calls", async () => {
    const list = call("blog__list_posts", {});
    const remove = call("blog__delete_post", { id: "p1" });
    const { llm, deps, history } = await setup([toolCalls(list), toolCalls(remove), answer("Deleted First.")], [true]);

    expect(await runTurn(history, "delete my first post", deps)).toBe("Deleted First.");
    expect(llm.requests).toHaveLength(3);
    expect(lastMessage(llm.requests[2].messages)).toEqual({
      role: "tool",
      tool_call_id: remove.id,
      content: '{"deleted":true,"id":"p1"}',
    });
  });

  it("runs several tool calls from one reply in order", async () => {
    const first = call("blog__delete_post", { id: "p1" });
    const second = call("blog__delete_post", { id: "p2" });
    const { llm, deps, questions, history } = await setup([toolCalls(first, second), answer("Both gone.")], [true, true]);

    await runTurn(history, "delete both", deps);
    expect(questions).toHaveLength(2);
    expect(posts).toEqual([]);
    expect(llm.requests[1].messages.slice(-2).map((m) => m.role === "tool" && m.tool_call_id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it("asks before a destructive tool and calls it when confirmed", async () => {
    const remove = call("blog__delete_post", { id: "p2" });
    const { deps, questions, history } = await setup([toolCalls(remove), answer("Done.")], [true]);

    await runTurn(history, "delete p2", deps);
    expect(questions).toEqual(['Allow blog__delete_post {"id":"p2"}? [y/N] ']);
    expect(posts.map((p) => p.id)).toEqual(["p1"]);
  });

  it("does not call a declined tool and tells the model", async () => {
    const remove = call("blog__delete_post", { id: "p2" });
    const { llm, deps, events, history } = await setup([toolCalls(remove), answer("Okay, kept it.")], [false]);

    expect(await runTurn(history, "delete p2", deps)).toBe("Okay, kept it.");
    expect(posts).toHaveLength(2);
    expect(events.some((e) => e.type === "tool_call")).toBe(false);
    expect(lastMessage(llm.requests[1].messages)).toMatchObject({
      role: "tool",
      tool_call_id: remove.id,
      content: expect.stringContaining("The user declined to run blog__delete_post"),
    });
  });

  it("passes a tool error result back to the model", async () => {
    const remove = call("blog__delete_post", { id: "missing" });
    const { llm, deps, events, history } = await setup([toolCalls(remove), answer("No such post.")], [true]);

    await runTurn(history, "delete missing", deps);
    expect(lastMessage(llm.requests[1].messages)).toMatchObject({ content: "Tool error: Post not found: missing" });
    expect(events).toContainEqual({
      type: "tool_result",
      server: "blog",
      name: "blog__delete_post",
      tool: "delete_post",
      text: "Post not found: missing",
      isError: true,
    });
  });

  it("returns malformed arguments to the model as an error", async () => {
    const broken = call("blog__delete_post", '{"id": ');
    const { llm, deps, questions, history } = await setup([toolCalls(broken), answer("Sorry.")]);

    await runTurn(history, "delete something", deps);
    expect(questions).toEqual([]);
    expect(lastMessage(llm.requests[1].messages)).toMatchObject({
      tool_call_id: broken.id,
      content: 'Error: The arguments are not valid JSON: {"id": ',
    });
  });

  it("answers an unknown tool name with an error", async () => {
    const unknown = call("blog__drop_database", {});
    const { llm, deps, history } = await setup([toolCalls(unknown), answer("I can't do that.")]);

    expect(await runTurn(history, "drop it", deps)).toBe("I can't do that.");
    expect(lastMessage(llm.requests[1].messages)).toMatchObject({
      tool_call_id: unknown.id,
      content: 'Error: Unknown tool "blog__drop_database". Use only the tools you were given.',
    });
  });

  it("stops after the maximum number of steps", async () => {
    const replies = Array.from({ length: MAX_STEPS + 1 }, () => toolCalls(call("blog__list_posts", {})));
    const { llm, deps, history } = await setup(replies);

    expect(await runTurn(history, "loop forever", deps)).toBe(
      `Stopped after ${MAX_STEPS} steps without a final answer. Try a simpler or more specific request.`,
    );
    expect(llm.requests).toHaveLength(MAX_STEPS);
  });

  it("turns a protocol or transport failure into a tool message", async () => {
    let serverDown = false;
    const handler = createMcpHandler(() => createPostsServer([]));
    mcp = await connectServers([{ name: "blog", url: "http://blog.test/mcp", auth: "none" }], {
      createTransport: (server) =>
        new StreamableHTTPClientTransport(new URL(server.url), {
          fetch: async (url, init) => {
            if (serverDown) {
              throw new TypeError("fetch failed");
            }
            return handler.fetch(new Request(url, init));
          },
        }),
    });
    const list = call("blog__list_posts", {});
    const llm = new ScriptedLlm([toolCalls(list), answer("The blog is not answering.")]);
    const events: LoopEvent[] = [];
    serverDown = true;

    const text = await runTurn(newConversation(["blog"]), "list", {
      llm,
      mcp,
      confirm: async () => false,
      onEvent: (event) => events.push(event),
    });

    expect(text).toBe("The blog is not answering.");
    expect(lastMessage(llm.requests[1].messages)).toMatchObject({
      tool_call_id: list.id,
      content: expect.stringContaining("Error: the call to blog__list_posts failed:"),
    });
    expect(events.some((e) => e.type === "tool_failed" && e.server === "blog")).toBe(true);
  });
});

describe("systemPrompt", () => {
  it("names the connected servers and explains the tool prefix", () => {
    const prompt = systemPrompt(["blog", "notion"]);
    expect(prompt).toContain("these connected services through the tools provided: blog, notion.");
    expect(prompt).toContain('"blog__list_posts" belongs to the blog service');
  });
});

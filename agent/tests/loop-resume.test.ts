import { afterEach, describe, expect, it } from "vitest";
import type { Message } from "../src/llm.ts";
import {
  continueTurn,
  MAX_STEPS,
  newConversation,
  stepsSinceUserMessage,
  unansweredCalls,
  type Decide,
  type LoopEvent,
} from "../src/loop.ts";
import { connectServers, type McpConnections } from "../src/mcp.ts";
import { answer, call, ScriptedLlm, toolCalls } from "./scripted-llm.ts";
import { createPostsServer, inProcessServers, type Post } from "./test-server.ts";

// The loop as the web agent drives it: the turn pauses when a call needs a
// decision, the history goes back to the browser, and a later request
// resumes the same history with the decisions.

let mcp: McpConnections | undefined;
let posts: Post[];

afterEach(async () => {
  await mcp?.close();
  mcp = undefined;
});

async function setup() {
  posts = [
    { id: "p1", title: "First" },
    { id: "p2", title: "Second" },
  ];
  const { configs, createTransport } = inProcessServers({ blog: () => createPostsServer(posts) });
  mcp = await connectServers(configs, { createTransport });
  const history: Message[] = [...newConversation(["blog"]), { role: "user", content: "tidy up" }];
  return { mcp, history };
}

const pause: Decide = () => "pause";
const tools = (history: Message[]) => history.filter((message) => message.role === "tool");

describe("continueTurn", () => {
  it("pauses before a call that needs confirmation and runs nothing", async () => {
    const { mcp, history } = await setup();
    const remove = call("blog__delete_post", { id: "p1" });
    const llm = new ScriptedLlm([toolCalls(remove)]);

    const outcome = await continueTurn(history, { llm, mcp, decide: pause });
    expect(outcome).toEqual({
      type: "confirm",
      calls: [
        { id: remove.id, name: "blog__delete_post", server: "blog", tool: "delete_post", args: { id: "p1" }, rawArguments: '{"id":"p1"}' },
      ],
    });
    expect(posts).toHaveLength(2);
    expect(unansweredCalls(history).map(({ id }) => id)).toEqual([remove.id]);
  });

  it("resumes with an approval: runs the call, then asks the LLM again", async () => {
    const { mcp, history } = await setup();
    const remove = call("blog__delete_post", { id: "p1" });
    await continueTurn(history, { llm: new ScriptedLlm([toolCalls(remove)]), mcp, decide: pause });

    const llm = new ScriptedLlm([answer("Deleted First.")]);
    const outcome = await continueTurn(history, { llm, mcp, decide: (pending) => pending.id === remove.id }, stepsSinceUserMessage(history));
    expect(outcome).toEqual({ type: "answer", text: "Deleted First." });
    expect(posts.map(({ id }) => id)).toEqual(["p2"]);
    expect(llm.requests[0].messages.at(-1)).toEqual({ role: "tool", tool_call_id: remove.id, content: '{"deleted":true,"id":"p1"}' });
  });

  it("resumes with a decline: tells the model, as the terminal agent does", async () => {
    const { mcp, history } = await setup();
    const remove = call("blog__delete_post", { id: "p1" });
    await continueTurn(history, { llm: new ScriptedLlm([toolCalls(remove)]), mcp, decide: pause });

    const events: LoopEvent[] = [];
    const llm = new ScriptedLlm([answer("Kept it.")]);
    await continueTurn(history, { llm, mcp, decide: () => false, onEvent: (event) => events.push(event) });
    expect(posts).toHaveLength(2);
    expect(events).toContainEqual({ type: "tool_declined", server: "blog", name: "blog__delete_post" });
    expect(tools(history)[0]).toMatchObject({
      tool_call_id: remove.id,
      content: expect.stringContaining("The user declined to run blog__delete_post"),
    });
  });

  it("keeps the order of a reply's calls across the pause and asks for all decisions at once", async () => {
    const { mcp, history } = await setup();
    const list = call("blog__list_posts", {});
    const first = call("blog__delete_post", { id: "p1" });
    const listAgain = call("blog__list_posts", {});
    const second = call("blog__delete_post", { id: "p2" });
    const outcome = await continueTurn(history, {
      llm: new ScriptedLlm([toolCalls(list, first, listAgain, second)]),
      mcp,
      decide: pause,
    });

    // The read-only call before the first destructive one has run.
    expect(tools(history).map((message) => message.role === "tool" && message.tool_call_id)).toEqual([list.id]);
    expect(outcome.type === "confirm" && outcome.calls.map(({ id }) => id)).toEqual([first.id, second.id]);

    const llm = new ScriptedLlm([answer("Done.")]);
    await continueTurn(history, { llm, mcp, decide: (pending) => pending.id === second.id });
    expect(tools(history).map((message) => message.role === "tool" && message.tool_call_id)).toEqual([
      list.id,
      first.id,
      listAgain.id,
      second.id,
    ]);
    expect(posts.map(({ id }) => id)).toEqual(["p1"]);
  });

  it("counts the steps of the turn across a pause", async () => {
    const { mcp, history } = await setup();
    const replies = Array.from({ length: MAX_STEPS - 1 }, () => toolCalls(call("blog__list_posts", {})));
    const remove = call("blog__delete_post", { id: "p1" });
    await continueTurn(history, { llm: new ScriptedLlm([...replies, toolCalls(remove)]), mcp, decide: pause });
    expect(stepsSinceUserMessage(history)).toBe(MAX_STEPS);

    const llm = new ScriptedLlm([answer("never asked")]);
    const outcome = await continueTurn(history, { llm, mcp, decide: () => true }, stepsSinceUserMessage(history));
    expect(outcome.type).toBe("step_limit");
    expect(llm.requests).toHaveLength(0);
    expect(posts).toHaveLength(1);
  });

  it("stops before an LLM request when the host says so", async () => {
    const { mcp, history } = await setup();
    const llm = new ScriptedLlm([toolCalls(call("blog__list_posts", {})), answer("late")]);
    let requests = 0;
    const outcome = await continueTurn(history, {
      llm,
      mcp,
      decide: pause,
      onEvent: (event) => {
        if (event.type === "llm_request") {
          requests++;
        }
      },
      shouldStop: () => (requests >= 1 ? "Out of time." : undefined),
    });
    expect(outcome).toEqual({ type: "stopped", text: "Out of time." });
    expect(llm.requests).toHaveLength(1);
  });
});

describe("unansweredCalls", () => {
  it("is empty when the history ends with a user message or an answer", () => {
    expect(unansweredCalls([{ role: "user", content: "hi" }])).toEqual([]);
    expect(unansweredCalls([{ role: "user", content: "hi" }, answer("hello")])).toEqual([]);
  });
});

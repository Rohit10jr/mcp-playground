import { confirmationQuestion, needsConfirmation, type AskUser } from "./confirm.ts";
import type { AssistantMessage, Llm, Message, ToolCall } from "./llm.ts";
import { errorMessage, resultText, type McpConnections } from "./mcp.ts";
import { toFunctionTool, type FunctionTool } from "./tools.ts";

export const MAX_STEPS = 8;

// Built from the connected servers, so the same agent works with the blog
// alone, Notion alone or both. The model only sees tool names, so it is told
// what the prefix in front of each name means.
export function systemPrompt(serverNames: string[]): string {
  return [
    `You are an assistant that works with these connected services through the tools provided: ${serverNames.join(", ")}.`,
    'Every tool name starts with the name of its service and two underscores, for example "blog__list_posts" belongs to the blog service.',
    "Use the tools to read and change data; never invent items, ids or contents.",
    "Before you get, update or delete an item, look up its id with a list, search or fetch tool.",
    "If a tool reports an error or the user declines a call, explain that briefly and continue.",
    "Answer concisely.",
  ].join(" ");
}

// What the loop reports while it works, so the terminal can show it.
// `name` is the prefixed name the model used (`blog__delete_post`), `tool`
// the server's own name for it (`delete_post`).
export type LoopEvent =
  | { type: "llm_request"; messages: Message[]; tools: FunctionTool[] }
  | { type: "llm_reply"; message: AssistantMessage }
  | { type: "tool_call"; server: string; name: string; tool: string; args: Record<string, unknown> }
  | { type: "tool_result"; server: string; name: string; tool: string; text: string; isError: boolean }
  | { type: "tool_declined"; server: string; name: string }
  | { type: "tool_failed"; server: string | undefined; name: string; message: string };

export type LoopDeps = {
  llm: Llm;
  mcp: McpConnections;
  confirm: AskUser;
  onEvent?: (event: LoopEvent) => void;
  maxSteps?: number;
};

// A tool call that needs a person's approval, as the host shows it: the
// prefixed name, where it goes, the parsed arguments and the raw argument
// string exactly as the model wrote it (what an approval must match).
export type PendingCall = {
  id: string;
  name: string;
  server: string;
  tool: string;
  args: Record<string, unknown>;
  rawArguments: string;
};

// The host's answer for a call that needs confirmation: run it (true),
// decline it (false), or "pause": end the turn here and ask the person
// first. A terminal can ask and wait, so it never pauses; a web request
// cannot wait for a click, so the web agent pauses, returns the pending
// calls to the browser and resumes the turn in the next request.
export type Decide = (call: PendingCall) => Promise<boolean | "pause"> | boolean | "pause";

export type TurnDeps = Omit<LoopDeps, "confirm"> & {
  decide: Decide;
  // Asked before every LLM request; a returned message ends the turn (used
  // by the web agent to stop before the platform's time limit kills it).
  shouldStop?: () => string | undefined;
};

// How a turn ended. "confirm": paused, waiting for decisions on `calls`.
export type TurnOutcome =
  | { type: "answer"; text: string }
  | { type: "confirm"; calls: PendingCall[] }
  | { type: "step_limit"; text: string }
  | { type: "stopped"; text: string };

export function newConversation(serverNames: string[]): Message[] {
  return [{ role: "system", content: systemPrompt(serverNames) }];
}

// One user turn. The LLM cannot run tools or speak MCP; it can only ask for a
// tool by name in its reply. The host (this loop) runs each requested tool
// through MCP, appends the results to the conversation and calls the LLM
// again, until the LLM answers without asking for tools. `history` is the
// whole conversation and is extended in place. The turn is usually the text
// the user typed; for an MCP prompt (/prompt) it is the messages the server
// returned from prompts/get, which take the place of the typed message.
export async function runTurn(history: Message[], userInput: string | Message[], deps: LoopDeps): Promise<string> {
  history.push(...(typeof userInput === "string" ? [{ role: "user" as const, content: userInput }] : userInput));
  const outcome = await continueTurn(history, {
    ...deps,
    decide: (call) => deps.confirm(confirmationQuestion(call.name, call.args)),
  });
  // The terminal asks and waits, so the turn never pauses for a decision.
  return outcome.type === "confirm" ? "" : outcome.text;
}

// The loop itself, resumable. It first answers the tool calls of the last
// assistant message that have no `tool` message yet (a turn resumed after
// the person decided), then goes on with LLM requests. `stepsUsed` is how
// many LLM requests this turn already made, so the step limit holds across
// a pause.
export async function continueTurn(history: Message[], deps: TurnDeps, stepsUsed = 0): Promise<TurnOutcome> {
  const { llm, mcp, onEvent = () => {}, maxSteps = MAX_STEPS } = deps;
  const tools = mcp.tools.map(({ name, tool }) => toFunctionTool(tool, name));

  const paused = await runToolCalls(unansweredCalls(history), history, deps, onEvent);
  if (paused) {
    return paused;
  }

  for (let step = stepsUsed; step < maxSteps; step++) {
    const stop = deps.shouldStop?.();
    if (stop !== undefined) {
      return { type: "stopped", text: stop };
    }
    onEvent({ type: "llm_request", messages: history, tools });
    const reply = await llm.complete(history, tools);
    onEvent({ type: "llm_reply", message: reply });
    history.push(reply);

    if (!reply.tool_calls?.length) {
      return { type: "answer", text: reply.content ?? "" };
    }

    const pausedHere = await runToolCalls(reply.tool_calls, history, deps, onEvent);
    if (pausedHere) {
      return pausedHere;
    }
  }

  return {
    type: "step_limit",
    text: `Stopped after ${maxSteps} steps without a final answer. Try a simpler or more specific request.`,
  };
}

// The tool calls of the last assistant message that no `tool` message has
// answered yet. Empty unless the history ends in the middle of a turn.
export function unansweredCalls(history: Message[]): ToolCall[] {
  let index = history.length - 1;
  while (index >= 0 && history[index].role === "tool") {
    index--;
  }
  const message = history[index];
  if (!message || message.role !== "assistant" || !message.tool_calls?.length) {
    return [];
  }
  const answered = new Set(
    history.slice(index + 1).map((entry) => (entry.role === "tool" ? entry.tool_call_id : undefined)),
  );
  return message.tool_calls.filter((call) => !answered.has(call.id));
}

// How many LLM requests the current turn made: the assistant messages since
// the last user message.
export function stepsSinceUserMessage(history: Message[]): number {
  let steps = 0;
  for (let index = history.length - 1; index >= 0 && history[index].role !== "user"; index--) {
    if (history[index].role === "assistant") {
      steps++;
    }
  }
  return steps;
}

// Every tool call must be answered by a `tool` message with its id before
// the next LLM request, even when it failed or was declined. Calls in one
// reply run one after another, in order. When the host pauses on a call,
// the calls from there on stay unanswered and the turn ends; the pending
// list holds every one of them that needs a decision, so the person can
// decide them all at once.
async function runToolCalls(
  calls: ToolCall[],
  history: Message[],
  deps: TurnDeps,
  onEvent: (event: LoopEvent) => void,
): Promise<TurnOutcome | undefined> {
  for (const [index, call] of calls.entries()) {
    const prepared = prepareCall(call, deps.mcp, onEvent);
    if (typeof prepared === "string") {
      history.push({ role: "tool", tool_call_id: call.id, content: prepared });
      continue;
    }
    if (prepared.needsConfirmation) {
      const decision = await deps.decide(prepared.pending);
      if (decision === "pause") {
        const pending = calls
          .slice(index)
          .map((later) => prepareCall(later, deps.mcp, () => {}))
          .flatMap((later) => (typeof later !== "string" && later.needsConfirmation ? [later.pending] : []));
        return { type: "confirm", calls: pending };
      }
      if (!decision) {
        onEvent({ type: "tool_declined", server: prepared.pending.server, name: prepared.pending.name });
        history.push({
          role: "tool",
          tool_call_id: call.id,
          content: `The user declined to run ${prepared.pending.name}, so it was not called. Do not retry it unless the user asks.`,
        });
        continue;
      }
    }
    history.push({ role: "tool", tool_call_id: call.id, content: await callTool(prepared.pending, deps.mcp, onEvent) });
  }
  return undefined;
}

// Checks a call before anything runs. A string is the error message to send
// back to the model.
function prepareCall(
  call: ToolCall,
  mcp: McpConnections,
  onEvent: (event: LoopEvent) => void,
): { pending: PendingCall; needsConfirmation: boolean } | string {
  // The model names a tool by its prefixed name; the route says which server
  // owns it and what that server calls it.
  const name = call.function.name;
  const route = mcp.find(name);
  if (!route) {
    const message = `Unknown tool "${name}". Use only the tools you were given.`;
    onEvent({ type: "tool_failed", server: undefined, name, message });
    return `Error: ${message}`;
  }

  // The model writes arguments as a JSON string and may get it wrong. That is
  // the model's mistake to fix, so it goes back as a tool message, not a crash.
  const args = parseArguments(call.function.arguments);
  if (typeof args === "string") {
    onEvent({ type: "tool_failed", server: route.server, name, message: args });
    return `Error: ${args}`;
  }

  return {
    pending: { id: call.id, name, server: route.server, tool: route.tool.name, args, rawArguments: call.function.arguments },
    needsConfirmation: needsConfirmation(route.tool.annotations),
  };
}

async function callTool(call: PendingCall, mcp: McpConnections, onEvent: (event: LoopEvent) => void): Promise<string> {
  const { name, server, tool, args } = call;
  onEvent({ type: "tool_call", server, name, tool, args });
  try {
    const result = await mcp.callTool(name, args);
    const text = resultText(result);
    const isError = result.isError === true;
    onEvent({ type: "tool_result", server, name, tool, text, isError });
    // A tool error result (`isError: true`) is the tool saying "this did not
    // work, here is why" (post not found, invalid input). The text is written
    // for the model, so we pass it on, marked as failed, and the model can
    // correct itself, e.g. look up the right id and try again.
    return isError ? `Tool error: ${text}` : text;
  } catch (error) {
    // A thrown error is a protocol or transport failure (server down,
    // timeout, JSON-RPC error). The model could not have caused or fixed it in
    // its arguments, but it still needs an answer for this call id.
    const message = errorMessage(error);
    onEvent({ type: "tool_failed", server, name, message });
    return `Error: the call to ${name} failed: ${message}`;
  }
}

function parseArguments(raw: string): Record<string, unknown> | string {
  if (raw.trim() === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return `The arguments must be a JSON object, got: ${raw}`;
  } catch {
    return `The arguments are not valid JSON: ${raw}`;
  }
}

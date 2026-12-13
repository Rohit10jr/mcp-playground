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
  const { llm, mcp, onEvent = () => {}, maxSteps = MAX_STEPS } = deps;
  const tools = mcp.tools.map(({ name, tool }) => toFunctionTool(tool, name));
  history.push(...(typeof userInput === "string" ? [{ role: "user" as const, content: userInput }] : userInput));

  for (let step = 0; step < maxSteps; step++) {
    onEvent({ type: "llm_request", messages: history, tools });
    const reply = await llm.complete(history, tools);
    onEvent({ type: "llm_reply", message: reply });
    history.push(reply);

    if (!reply.tool_calls?.length) {
      return reply.content ?? "";
    }

    // Every tool call must be answered by a `tool` message with its id before
    // the next LLM request, even when it failed or was declined. Calls in one
    // reply run one after another, in order.
    for (const call of reply.tool_calls) {
      const content = await runToolCall(call, deps, onEvent);
      history.push({ role: "tool", tool_call_id: call.id, content });
    }
  }

  return `Stopped after ${maxSteps} steps without a final answer. Try a simpler or more specific request.`;
}

async function runToolCall(call: ToolCall, deps: LoopDeps, onEvent: (event: LoopEvent) => void): Promise<string> {
  // The model names a tool by its prefixed name; the route says which server
  // owns it and what that server calls it.
  const name = call.function.name;
  const route = deps.mcp.find(name);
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

  if (needsConfirmation(route.tool.annotations)) {
    const approved = await deps.confirm(confirmationQuestion(name, args));
    if (!approved) {
      onEvent({ type: "tool_declined", server: route.server, name });
      return `The user declined to run ${name}, so it was not called. Do not retry it unless the user asks.`;
    }
  }

  const tool = route.tool.name;
  onEvent({ type: "tool_call", server: route.server, name, tool, args });
  try {
    const result = await deps.mcp.callTool(name, args);
    const text = resultText(result);
    const isError = result.isError === true;
    onEvent({ type: "tool_result", server: route.server, name, tool, text, isError });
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
    onEvent({ type: "tool_failed", server: route.server, name, message });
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

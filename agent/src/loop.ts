import { confirmationQuestion, needsConfirmation, type AskUser } from "./confirm.ts";
import type { AssistantMessage, Llm, Message, ToolCall } from "./llm.ts";
import { errorMessage, resultText, type McpConnections } from "./mcp.ts";
import { toFunctionTool, type FunctionTool } from "./tools.ts";

export const MAX_STEPS = 8;

export const SYSTEM_PROMPT = [
  "You are an assistant that manages the posts of a blog through the tools provided.",
  "Use the tools to read and change posts; never invent posts, ids or contents.",
  "Before you get, update or delete a post, look up its id with list_posts or search_posts.",
  "If a tool reports an error or the user declines a call, explain that briefly and continue.",
  "Answer concisely.",
].join(" ");

// What the loop reports while it works, so the terminal can show it.
export type LoopEvent =
  | { type: "llm_request"; messages: Message[]; tools: FunctionTool[] }
  | { type: "llm_reply"; message: AssistantMessage }
  | { type: "tool_call"; server: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; server: string; name: string; text: string; isError: boolean }
  | { type: "tool_declined"; server: string; name: string }
  | { type: "tool_failed"; server: string | undefined; name: string; message: string };

export type LoopDeps = {
  llm: Llm;
  mcp: McpConnections;
  confirm: AskUser;
  onEvent?: (event: LoopEvent) => void;
  maxSteps?: number;
};

export function newConversation(): Message[] {
  return [{ role: "system", content: SYSTEM_PROMPT }];
}

// One user turn. The LLM cannot run tools or speak MCP; it can only ask for a
// tool by name in its reply. The host (this loop) runs each requested tool
// through MCP, appends the results to the conversation and calls the LLM
// again, until the LLM answers without asking for tools. `history` is the
// whole conversation and is extended in place.
export async function runTurn(history: Message[], userText: string, deps: LoopDeps): Promise<string> {
  const { llm, mcp, onEvent = () => {}, maxSteps = MAX_STEPS } = deps;
  const tools = mcp.tools.map(({ tool }) => toFunctionTool(tool));
  history.push({ role: "user", content: userText });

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
    const approved = await deps.confirm(confirmationQuestion(route.server, name, args));
    if (!approved) {
      onEvent({ type: "tool_declined", server: route.server, name });
      return `The user declined to run ${name}, so it was not called. Do not retry it unless the user asks.`;
    }
  }

  onEvent({ type: "tool_call", server: route.server, name, args });
  try {
    const result = await deps.mcp.callTool(name, args);
    const text = resultText(result);
    const isError = result.isError === true;
    onEvent({ type: "tool_result", server: route.server, name, text, isError });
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

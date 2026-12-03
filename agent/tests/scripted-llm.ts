import type { AssistantMessage, Llm, Message, ToolCall } from "../src/llm.ts";
import type { FunctionTool } from "../src/tools.ts";

// A stand-in for Groq: returns scripted replies in order and records every
// request it received (copied, since the loop keeps extending the history).
export class ScriptedLlm implements Llm {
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
export function call(name: string, args: string | Record<string, unknown>): ToolCall {
  const id = `call_${nextId++}`;
  return { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } };
}

export const toolCalls = (...calls: ToolCall[]): AssistantMessage => ({ role: "assistant", content: null, tool_calls: calls });
export const answer = (text: string): AssistantMessage => ({ role: "assistant", content: text });

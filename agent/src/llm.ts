import Groq, { APIConnectionError, APIError, AuthenticationError, RateLimitError } from "groq-sdk";
import type { FunctionTool } from "./tools.ts";

// The conversation in the chat-completions message format that Groq uses.
// A reply that wants tools carries `tool_calls`; each result goes back as a
// `tool` message whose `tool_call_id` names the call it answers.
export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type AssistantMessage = {
  role: "assistant";
  content: string | null;
  tool_calls?: ToolCall[];
};

export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | AssistantMessage
  | { role: "tool"; tool_call_id: string; content: string };

// The only thing the agent loop needs from an LLM. Tests pass a scripted
// stand-in; the real one is GroqLlm.
export interface Llm {
  complete(messages: Message[], tools: FunctionTool[]): Promise<AssistantMessage>;
}

export class LlmError extends Error {}

export class GroqLlm implements Llm {
  private readonly client: Groq;
  private readonly model: string;

  constructor(apiKey: string, model: string) {
    this.client = new Groq({ apiKey });
    this.model = model;
  }

  async complete(messages: Message[], tools: FunctionTool[]): Promise<AssistantMessage> {
    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        messages,
        ...(tools.length > 0 ? { tools, tool_choice: "auto" as const } : {}),
      });
      const message = completion.choices[0]?.message;
      if (!message) {
        throw new LlmError("Groq returned no message.");
      }
      // Keep only what the loop and the next request need.
      return {
        role: "assistant",
        content: message.content,
        ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
      };
    } catch (error) {
      throw error instanceof LlmError ? error : new LlmError(describeGroqError(error, this.model));
    }
  }
}

export function describeGroqError(error: unknown, model: string): string {
  if (error instanceof RateLimitError) {
    const retryAfter = error.headers?.get("retry-after");
    const wait = retryAfter ? ` Retry after ${retryAfter}s.` : " Wait a moment and try again.";
    return `Groq rate limit reached (429) for model ${model}.${wait}`;
  }
  if (error instanceof AuthenticationError) {
    return "Groq rejected the API key (401). Check GROQ_API_KEY in .env.local.";
  }
  if (error instanceof APIConnectionError) {
    return `Could not reach Groq: ${error.message}`;
  }
  if (error instanceof APIError) {
    return `Groq API error ${error.status ?? ""}: ${apiErrorMessage(error)}`;
  }
  return `LLM call failed: ${error instanceof Error ? error.message : String(error)}`;
}

// Groq's error body is { error: { message, type, code } }; fall back to the
// SDK's own message (which embeds the raw body) when it is not.
function apiErrorMessage(error: APIError): string {
  const body = error.error as { error?: { message?: unknown } } | undefined;
  const message = typeof body?.error?.message === "string" ? body.error.message : error.message;
  return message.split("\n")[0];
}

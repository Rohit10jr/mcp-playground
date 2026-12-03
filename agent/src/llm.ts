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

// What a run of requests cost, as Groq reports it in each reply's `usage`.
export type UsageTotals = {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export function emptyUsage(): UsageTotals {
  return { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

type ReportedUsage = { prompt_tokens: number; completion_tokens: number; total_tokens: number };

export function addUsage(totals: UsageTotals, usage: ReportedUsage | null | undefined): void {
  totals.requests += 1;
  totals.promptTokens += usage?.prompt_tokens ?? 0;
  totals.completionTokens += usage?.completion_tokens ?? 0;
  totals.totalTokens += usage?.total_tokens ?? 0;
}

export class GroqLlm implements Llm {
  private readonly client: Groq;
  private readonly model: string;
  // Added up over every completed request, for `npm run compare`.
  readonly usage: UsageTotals = emptyUsage();

  // `timeoutMs` and `maxRetries` go to the SDK as they are (its defaults:
  // 60 s per request and 2 retries). The web agent sets them lower so a
  // slow request cannot use up the whole function time limit.
  constructor(
    apiKey: string,
    model: string,
    options: { timeoutMs?: number; maxRetries?: number; fetch?: typeof fetch } = {},
  ) {
    this.client = new Groq({
      apiKey,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
      ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    });
    this.model = model;
  }

  async complete(messages: Message[], tools: FunctionTool[]): Promise<AssistantMessage> {
    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        messages,
        ...(tools.length > 0 ? { tools, tool_choice: "auto" as const } : {}),
      });
      addUsage(this.usage, completion.usage);
      const message = completion.choices[0]?.message;
      if (!message) {
        throw new LlmError("Groq returned no message.");
      }
      // Keep only what the loop and the next request need.
      return {
        role: "assistant",
        // A reply with tool calls may carry no content at all; the format
        // (and the next request) expects null then.
        content: message.content ?? null,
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

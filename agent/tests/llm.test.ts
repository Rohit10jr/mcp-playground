import { APIConnectionError, AuthenticationError, BadRequestError, RateLimitError } from "groq-sdk";
import { describe, expect, it } from "vitest";
import { addUsage, describeGroqError, emptyUsage, GroqLlm } from "../src/llm.ts";

const model = "openai/gpt-oss-20b";
const body = (message: string) => ({ error: { message, type: "invalid_request_error" } });

describe("describeGroqError", () => {
  it("reports a rate limit with the retry-after header", () => {
    const error = new RateLimitError(429, body("Rate limit reached"), undefined, new Headers({ "retry-after": "7" }));
    expect(describeGroqError(error, model)).toBe(
      "Groq rate limit reached (429) for model openai/gpt-oss-20b. Retry after 7s.",
    );
  });

  it("reports a rate limit without a retry-after header", () => {
    const error = new RateLimitError(429, body("Rate limit reached"), undefined, new Headers());
    expect(describeGroqError(error, model)).toBe(
      "Groq rate limit reached (429) for model openai/gpt-oss-20b. Wait a moment and try again.",
    );
  });

  it("points at the key on a 401", () => {
    const error = new AuthenticationError(401, body("Invalid API Key"), undefined, new Headers());
    expect(describeGroqError(error, model)).toBe("Groq rejected the API key (401). Check GROQ_API_KEY in .env.local.");
  });

  it("reports other API errors in one line", () => {
    const error = new BadRequestError(400, body("tool call validation failed\nmore detail"), undefined, new Headers());
    expect(describeGroqError(error, model)).toBe("Groq API error 400: tool call validation failed");
  });

  it("reports connection failures", () => {
    const error = new APIConnectionError({ message: "Connection error." });
    expect(describeGroqError(error, model)).toBe("Could not reach Groq: Connection error.");
  });
});

describe("addUsage", () => {
  it("adds up the usage of every request", () => {
    const totals = emptyUsage();
    addUsage(totals, { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
    addUsage(totals, { prompt_tokens: 150, completion_tokens: 5, total_tokens: 155 });
    expect(totals).toEqual({ requests: 2, promptTokens: 250, completionTokens: 25, totalTokens: 275 });
  });

  it("counts a request whose reply has no usage", () => {
    const totals = emptyUsage();
    addUsage(totals, undefined);
    expect(totals).toEqual({ requests: 1, promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  });
});

describe("GroqLlm", () => {
  it("turns a reply without content into content: null", async () => {
    const toolCall = { id: "call_1", type: "function", function: { name: "blog__list_posts", arguments: "{}" } };
    const fetch = async () =>
      Response.json({
        id: "x",
        object: "chat.completion",
        created: 0,
        model,
        choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", tool_calls: [toolCall] } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    const llm = new GroqLlm("test-key", model, { fetch, maxRetries: 0 });
    expect(await llm.complete([{ role: "user", content: "hi" }], [])).toEqual({ role: "assistant", content: null, tool_calls: [toolCall] });
    expect(llm.usage).toEqual({ requests: 1, promptTokens: 10, completionTokens: 2, totalTokens: 12 });
  });
});

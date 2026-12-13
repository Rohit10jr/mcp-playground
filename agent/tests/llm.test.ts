import { APIConnectionError, AuthenticationError, BadRequestError, RateLimitError } from "groq-sdk";
import { describe, expect, it } from "vitest";
import { describeGroqError } from "../src/llm.ts";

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

import { GroqLlm } from "../../agent/src/llm.ts";
import { readJson } from "./body";
import { ChatInputError, startChat, type ChatDeps } from "./chat";
import { requestCookies } from "./cookies";
import { chatRequestSchema, MAX_BODY_BYTES } from "./conversation";
import { guard, jsonError } from "./guard";

// Groq: one try plus one retry, each at most 20 s, so a slow reply cannot
// use up the function's whole time.
export const GROQ_TIMEOUT_MS = 20_000;
export const GROQ_MAX_RETRIES = 1;

export type ChatRouteOptions = {
  timeLimitSeconds: number;
  // Tests replace the LLM and the MCP transports.
  createLlm?: (apiKey: string, model: string) => ChatDeps["llm"];
  createTransport?: ChatDeps["createTransport"];
};

export async function handleChat(request: Request, options: ChatRouteOptions): Promise<Response> {
  const context = await guard(request, { csrf: true });
  if (context instanceof Response) {
    return context;
  }
  const { settings, session, origin } = context;
  if (!settings.groqApiKey) {
    return jsonError(503, "GROQ_API_KEY is not set on the server, so the agent has no LLM. See web-agent/README.md.");
  }
  const body = await readJson(request, chatRequestSchema, MAX_BODY_BYTES);
  if (typeof body === "string") {
    return jsonError(400, body);
  }
  // The key stays on the server: the browser never sees it.
  const createLlm =
    options.createLlm ??
    ((apiKey: string, model: string) => new GroqLlm(apiKey, model, { timeoutMs: GROQ_TIMEOUT_MS, maxRetries: GROQ_MAX_RETRIES }));
  try {
    const { cookies, events } = await startChat(body, {
      settings,
      session,
      origin,
      cookies: requestCookies(request),
      llm: createLlm(settings.groqApiKey, settings.model),
      timeLimitSeconds: options.timeLimitSeconds,
      ...(options.createTransport ? { createTransport: options.createTransport } : {}),
    });
    const headers = new Headers({
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    });
    cookies.forEach((cookie) => headers.append("set-cookie", cookie));
    return new Response(events, { headers });
  } catch (error) {
    if (error instanceof ChatInputError) {
      return jsonError(error.status, error.message);
    }
    throw error;
  }
}

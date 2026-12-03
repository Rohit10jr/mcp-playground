import { compact } from "./display.ts";

// Groq's other way of using MCP ("remote MCP" in its Responses API): we do not
// connect to the MCP server at all. We send Groq the server's URL inside a
// `tools` entry of type "mcp", and Groq's own servers become the MCP client:
// they list the server's tools, let the model pick, send tools/call, feed the
// results back to the model and loop until there is an answer, all inside
// ONE HTTP request from us. Compare src/loop.ts, where we do each of those
// steps ourselves.
//
// groq-sdk 1.6.0 has no Responses API (no `client.responses`), so this file
// calls the endpoint with plain `fetch` and describes the parts of the
// request and response it uses with small hand-written types. The shapes
// below are the ones observed in live responses (see tests/fixtures/).

export const RESPONSES_URL = "https://api.groq.com/openai/v1/responses";
export const DEFAULT_MAX_OUTPUT_TOKENS = 1000;
const MAX_TEXT_LENGTH = 200;

export const NOT_PUBLIC_HINT =
  "Groq's servers must be able to reach the MCP server; localhost will not work. Use a public https URL.";

export type RemoteMcpServer = {
  label: string;
  url: string;
  // Tool names Groq may offer the model; undefined means every tool.
  allowedTools?: string[];
};

export type McpToolEntry = {
  type: "mcp";
  server_label: string;
  server_url: string;
  // "never": Groq calls tools without stopping to ask. With "always" Groq
  // stops before a call and returns an `mcp_approval_request` instead.
  require_approval: "never" | "always";
  allowed_tools?: string[];
  // Where an API key or OAuth token for the MCP server would have to go: to
  // Groq, inside this request. Not used here (the demo servers need none).
  headers?: Record<string, string>;
};

export type ResponsesRequest = {
  model: string;
  input: string;
  max_output_tokens: number;
  tools: McpToolEntry[];
};

// The output items of a response, in the order they happened. Only the
// fields this file reads are listed.
type OutputItem =
  | { type: "mcp_list_tools"; server_label: string; tools: { name: string }[]; error?: string | null }
  | {
      type: "mcp_call";
      server_label: string;
      name: string;
      arguments: string;
      output?: string | null;
      error?: string | null;
    }
  | { type: "mcp_approval_request"; server_label: string; name: string; arguments: string }
  | { type: "message"; content: { type: string; text?: string }[] }
  | { type: "reasoning" };

type ResponsesResult = {
  status?: string;
  output?: OutputItem[];
  usage?: { input_tokens: number; output_tokens: number; total_tokens: number };
};

// The HTTP call, behind a function so tests can feed recorded replies.
export type HttpReply = { status: number; retryAfter: string | null; body: unknown };
export type ResponsesTransport = (request: ResponsesRequest) => Promise<HttpReply>;

export function fetchTransport(apiKey: string, fetchFn: typeof fetch = fetch): ResponsesTransport {
  return async (request) => {
    const response = await fetchFn(RESPONSES_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(request),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON (e.g. a proxy's error page): keep the text for the message.
    }
    return { status: response.status, retryAfter: response.headers.get("retry-after"), body };
  };
}

export type BuiltinMcpCall = { server: string; name: string; arguments: string; output?: string; error?: string };

export type BuiltinSummary = {
  status: string;
  answer: string;
  // Reported by Groq in `mcp_list_tools`: what its MCP client discovered.
  toolsDiscovered: string[];
  calls: BuiltinMcpCall[];
  // Calls Groq stopped before because they need approval.
  approvalRequests: { server: string; name: string; arguments: string }[];
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  elapsedMs: number;
};

export class BuiltinMcpError extends Error {}

export type AskOptions = {
  model: string;
  transport: ResponsesTransport;
  maxOutputTokens?: number;
  now?: () => number;
};

export async function askWithRemoteMcp(prompt: string, server: RemoteMcpServer, options: AskOptions): Promise<BuiltinSummary> {
  const { model, transport, maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS, now = Date.now } = options;
  // Groq connects to the URL from its own data centre, so a server on this
  // machine or a private network is out of its reach.
  if (isLocalUrl(server.url)) {
    throw new BuiltinMcpError(`${server.url} is not a public address. ${NOT_PUBLIC_HINT}`);
  }

  const request: ResponsesRequest = {
    model,
    input: prompt,
    max_output_tokens: maxOutputTokens,
    tools: [
      {
        type: "mcp",
        server_label: server.label,
        server_url: server.url,
        require_approval: "never",
        ...(server.allowedTools ? { allowed_tools: server.allowedTools } : {}),
      },
    ],
  };

  const started = now();
  let reply: HttpReply;
  try {
    reply = await transport(request);
  } catch (error) {
    throw new BuiltinMcpError(`Could not reach Groq: ${error instanceof Error ? error.message : String(error)}`);
  }
  const elapsedMs = now() - started;

  if (reply.status < 200 || reply.status >= 300) {
    throw new BuiltinMcpError(describeResponsesError(reply, model));
  }
  return { ...summarizeResponse(reply.body), elapsedMs };
}

// Everything we learn about what happened on Groq's side comes from these
// output items, after the fact: we could not watch, stop or change a call
// while it ran.
export function summarizeResponse(body: unknown): Omit<BuiltinSummary, "elapsedMs"> {
  const result = (typeof body === "object" && body !== null ? body : {}) as ResponsesResult;
  const summary: Omit<BuiltinSummary, "elapsedMs"> = {
    status: result.status ?? "unknown",
    answer: "",
    toolsDiscovered: [],
    calls: [],
    approvalRequests: [],
  };
  const answerParts: string[] = [];

  for (const item of result.output ?? []) {
    switch (item.type) {
      case "mcp_list_tools":
        summary.toolsDiscovered.push(...item.tools.map(({ name }) => name));
        break;
      case "mcp_call":
        summary.calls.push({
          server: item.server_label,
          name: item.name,
          arguments: item.arguments,
          ...(item.output != null ? { output: compact(item.output, MAX_TEXT_LENGTH) } : {}),
          ...(item.error != null ? { error: compact(item.error, MAX_TEXT_LENGTH) } : {}),
        });
        break;
      case "mcp_approval_request":
        summary.approvalRequests.push({ server: item.server_label, name: item.name, arguments: item.arguments });
        break;
      case "message":
        answerParts.push(...item.content.flatMap((part) => (part.type === "output_text" && part.text ? [part.text] : [])));
        break;
    }
  }

  summary.answer = answerParts.join("\n");
  if (result.usage) {
    summary.usage = {
      inputTokens: result.usage.input_tokens,
      outputTokens: result.usage.output_tokens,
      totalTokens: result.usage.total_tokens,
    };
  }
  return summary;
}

// Same wording as describeGroqError in llm.ts, for an answer we got from
// fetch instead of the SDK.
export function describeResponsesError(reply: HttpReply, model: string): string {
  const { status, retryAfter } = reply;
  const error = errorBody(reply.body);
  if (status === 429) {
    const wait = retryAfter ? ` Retry after ${retryAfter}s.` : " Wait a moment and try again.";
    return `Groq rate limit reached (429) for model ${model}.${wait}`;
  }
  if (status === 401) {
    return "Groq rejected the API key (401). Check GROQ_API_KEY in .env.local.";
  }
  // Observed: Groq answers 424 with type "external_connector_error" when
  // its MCP client cannot use the server, e.g. "Error retrieving tool list
  // from MCP server: 'blog'. Reason: restricted server URL" for localhost.
  if (error.type === "external_connector_error" || /MCP server/i.test(error.message)) {
    return `Groq could not use the MCP server (${status}): ${error.message} ${NOT_PUBLIC_HINT}`;
  }
  return `Groq API error ${status}: ${error.message}`;
}

function errorBody(body: unknown): { message: string; type?: string } {
  const error = (body as { error?: { message?: unknown; type?: unknown } } | undefined)?.error;
  if (typeof error?.message === "string") {
    return {
      message: error.message.split("\n")[0],
      ...(typeof error.type === "string" ? { type: error.type } : {}),
    };
  }
  return { message: compact(typeof body === "string" ? body : JSON.stringify(body ?? ""), MAX_TEXT_LENGTH) };
}

// localhost, 127.x, ::1, 0.0.0.0 and the private IPv4 ranges: addresses that
// mean "this machine" or "my own network", which Groq's servers cannot reach.
export function isLocalUrl(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]" || hostname === "0.0.0.0") {
    return true;
  }
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
}

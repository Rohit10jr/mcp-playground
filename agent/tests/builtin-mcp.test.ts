import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  askWithRemoteMcp,
  BuiltinMcpError,
  describeResponsesError,
  fetchTransport,
  isLocalUrl,
  NOT_PUBLIC_HINT,
  RESPONSES_URL,
  summarizeResponse,
  type HttpReply,
  type ResponsesRequest,
} from "../src/builtin-mcp.ts";

// Real Groq Responses API replies (openai/gpt-oss-20b with
// https://mcp.deepwiki.com/mcp attached), with the reasoning text shortened.
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const withCall = fixture("responses-mcp-call.json");
const withApproval = fixture("responses-mcp-approval.json");

const model = "openai/gpt-oss-20b";
const server = { label: "deepwiki", url: "https://mcp.deepwiki.com/mcp", allowedTools: ["read_wiki_structure"] };

function recordingTransport(reply: HttpReply) {
  const requests: ResponsesRequest[] = [];
  const transport = async (request: ResponsesRequest) => {
    requests.push(request);
    return reply;
  };
  return { requests, transport };
}

// A clock that moves 1500 ms between the two readings around the request.
function steppingClock() {
  let time = 1000;
  return () => (time += 1500) - 1500;
}

describe("summarizeResponse", () => {
  it("reads the tools, the MCP call, the answer and the usage from a real response", () => {
    const summary = summarizeResponse(withCall);
    expect(summary.status).toBe("completed");
    expect(summary.toolsDiscovered).toEqual(["read_wiki_structure"]);
    expect(summary.calls).toHaveLength(1);
    expect(summary.calls[0]).toMatchObject({
      server: "deepwiki",
      name: "read_wiki_structure",
      arguments: '{"repoName":"expressjs/cors"}',
    });
    expect(summary.calls[0].output).toMatch(/^\{"result":"Available pages for expressjs\/cors:/);
    expect(summary.calls[0].output).toMatch(/\.\.\. \(\d+ chars\)$/);
    expect(summary.answer).toBe(
      "1 CORS Middleware Overview, 2 Configuration Options, 3 Implementation Patterns, 4 Internal Architecture, 5 Security Considerations",
    );
    expect(summary.usage).toEqual({ inputTokens: 709, outputTokens: 241, totalTokens: 950 });
    expect(summary.approvalRequests).toEqual([]);
  });

  it("reports the call Groq stopped before when approval is required", () => {
    const summary = summarizeResponse(withApproval);
    expect(summary.calls).toEqual([]);
    expect(summary.answer).toBe("");
    expect(summary.approvalRequests).toEqual([
      { server: "deepwiki", name: "read_wiki_structure", arguments: '{"repoName":"expressjs/cors"}' },
    ]);
  });

  it("keeps a call's error", () => {
    const summary = summarizeResponse({
      output: [{ type: "mcp_call", server_label: "s", name: "t", arguments: "{}", output: null, error: "boom" }],
    });
    expect(summary.calls).toEqual([{ server: "s", name: "t", arguments: "{}", error: "boom" }]);
  });

  it("copes with a body that is not a response", () => {
    expect(summarizeResponse("oops")).toEqual({
      status: "unknown",
      answer: "",
      toolsDiscovered: [],
      calls: [],
      approvalRequests: [],
    });
  });
});

describe("askWithRemoteMcp", () => {
  it("sends one request with the MCP server attached and summarizes the reply", async () => {
    const { requests, transport } = recordingTransport({ status: 200, retryAfter: null, body: withCall });
    const summary = await askWithRemoteMcp("list the topics", server, {
      model,
      transport,
      maxOutputTokens: 400,
      now: steppingClock(),
    });

    expect(requests).toEqual([
      {
        model,
        input: "list the topics",
        max_output_tokens: 400,
        tools: [
          {
            type: "mcp",
            server_label: "deepwiki",
            server_url: "https://mcp.deepwiki.com/mcp",
            require_approval: "never",
            allowed_tools: ["read_wiki_structure"],
          },
        ],
      },
    ]);
    expect(summary.elapsedMs).toBe(1500);
    expect(summary.calls.map(({ name }) => name)).toEqual(["read_wiki_structure"]);
  });

  it("leaves out allowed_tools when every tool is allowed", async () => {
    const { requests, transport } = recordingTransport({ status: 200, retryAfter: null, body: withCall });
    await askWithRemoteMcp("hi", { label: "deepwiki", url: server.url }, { model, transport });
    expect(requests[0].tools[0]).not.toHaveProperty("allowed_tools");
  });

  it("refuses a localhost URL before sending anything", async () => {
    const { requests, transport } = recordingTransport({ status: 200, retryAfter: null, body: withCall });
    const ask = askWithRemoteMcp("hi", { label: "blog", url: "http://localhost:3000/api/mcp" }, { model, transport });
    await expect(ask).rejects.toThrow(BuiltinMcpError);
    await expect(ask).rejects.toThrow(`http://localhost:3000/api/mcp is not a public address. ${NOT_PUBLIC_HINT}`);
    expect(requests).toEqual([]);
  });

  it("turns an error status into a readable error", async () => {
    const { transport } = recordingTransport({ status: 429, retryAfter: "3", body: {} });
    await expect(askWithRemoteMcp("hi", server, { model, transport })).rejects.toThrow(
      "Groq rate limit reached (429) for model openai/gpt-oss-20b. Retry after 3s.",
    );
  });

  it("reports a network failure", async () => {
    const transport = async () => {
      throw new Error("fetch failed");
    };
    await expect(askWithRemoteMcp("hi", server, { model, transport })).rejects.toThrow("Could not reach Groq: fetch failed");
  });
});

describe("describeResponsesError", () => {
  const reply = (status: number, body: unknown, retryAfter: string | null = null): HttpReply => ({
    status,
    retryAfter,
    body,
  });

  it("reports a rate limit without a retry-after header", () => {
    expect(describeResponsesError(reply(429, {}), model)).toBe(
      "Groq rate limit reached (429) for model openai/gpt-oss-20b. Wait a moment and try again.",
    );
  });

  it("points at the key on a 401", () => {
    expect(describeResponsesError(reply(401, { error: { message: "Invalid API Key" } }), model)).toBe(
      "Groq rejected the API key (401). Check GROQ_API_KEY in .env.local.",
    );
  });

  it("adds the public-URL hint when Groq cannot use the MCP server", () => {
    // The real body Groq returned for server_url http://localhost:3000/api/mcp.
    const body = {
      error: {
        message: "Error retrieving tool list from MCP server: 'blog'. Reason: restricted server URL",
        type: "external_connector_error",
        param: "tools",
        code: "http_error",
      },
    };
    expect(describeResponsesError(reply(424, body), model)).toBe(
      `Groq could not use the MCP server (424): Error retrieving tool list from MCP server: 'blog'. Reason: restricted server URL ${NOT_PUBLIC_HINT}`,
    );
  });

  it("reports other errors in one line", () => {
    const body = { error: { message: "Please reduce the length of the messages\nmore", type: "invalid_request_error" } };
    expect(describeResponsesError(reply(400, body), model)).toBe(
      "Groq API error 400: Please reduce the length of the messages",
    );
  });

  it("reports a body that is not JSON", () => {
    expect(describeResponsesError(reply(502, "Bad gateway"), model)).toBe("Groq API error 502: Bad gateway");
  });
});

describe("fetchTransport", () => {
  it("posts the request as JSON with the key and parses the reply", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ status: "completed" }), { status: 200, headers: { "retry-after": "2" } });
    }) as unknown as typeof fetch;
    const request: ResponsesRequest = { model, input: "hi", max_output_tokens: 10, tools: [] };

    const reply = await fetchTransport("test-key", fakeFetch)(request);

    expect(reply).toEqual({ status: 200, retryAfter: "2", body: { status: "completed" } });
    expect(seen[0].url).toBe(RESPONSES_URL);
    expect(seen[0].init.method).toBe("POST");
    expect((seen[0].init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
    expect(JSON.parse(seen[0].init.body as string)).toEqual(request);
  });
});

describe("isLocalUrl", () => {
  it.each([
    "http://localhost:3000/api/mcp",
    "http://127.0.0.1:3000/api/mcp",
    "http://[::1]:3000/mcp",
    "http://0.0.0.0/mcp",
    "http://blog.localhost/mcp",
    "http://192.168.1.20/mcp",
    "http://10.0.0.5/mcp",
    "http://172.20.0.1/mcp",
  ])("treats %s as local", (url) => {
    expect(isLocalUrl(url)).toBe(true);
  });

  it.each(["https://mcp.deepwiki.com/mcp", "https://my-blog.vercel.app/api/mcp", "http://172.32.0.1/mcp"])(
    "treats %s as public",
    (url) => {
      expect(isLocalUrl(url)).toBe(false);
    },
  );
});

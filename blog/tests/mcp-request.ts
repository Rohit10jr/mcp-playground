export const PROTOCOL_VERSION = "2026-07-28";

export type McpHandler = (request: Request) => Promise<Response>;

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

let nextId = 1;

// Sends one JSON-RPC request the way a 2026-07-28 client does over Streamable
// HTTP: one POST per message, no initialize handshake and no session. Instead,
// every request carries the protocol version and client capabilities in
// `params._meta`, and mirrors the version, method and tool name into headers
// so proxies can route without reading the body (the server rejects a request
// whose headers and body disagree).
export async function mcpRequest(
  handler: McpHandler,
  method: string,
  params: Record<string, unknown> = {},
): Promise<JsonRpcResponse> {
  const request = buildMcpRequest(method, params);
  const id = ((await request.clone().json()) as { id: number }).id;
  return parseResponse(await handler(request), id);
}

export function buildMcpRequest(
  method: string,
  params: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {},
  url = "http://localhost/api/mcp",
): Request {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
    ...extraHeaders,
  };
  // Mcp-Name mirrors `params.name` (tools/call, prompts/get) or `params.uri`
  // (resources/read).
  const name = params.name ?? params.uri;
  if (typeof name === "string") {
    headers["Mcp-Name"] = name;
  }
  const body = {
    jsonrpc: "2.0",
    id: nextId++,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "blog-tests", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  };
  return new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
}

// The server may answer with a single JSON body or with a Server-Sent Events
// stream (used when it sends notifications before the result). In the SSE case
// each `data:` line holds one JSON-RPC message; the response to our request is
// the one carrying our id.
export async function parseResponse(response: Response, id: number): Promise<JsonRpcResponse> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(text) as JsonRpcResponse;
  }
  const messages = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice("data:".length)) as JsonRpcResponse);
  const match = messages.find((message) => message.id === id);
  if (!match) {
    throw new Error(`No JSON-RPC response with id ${id} in SSE stream: ${text}`);
  }
  return match;
}

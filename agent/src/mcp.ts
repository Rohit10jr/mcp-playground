import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type Tool,
  type Transport,
} from "@modelcontextprotocol/client";
import type { ServerConfig } from "./config.ts";

export type ConnectedServer = {
  config: ServerConfig;
  client: Client;
  tools: Tool[];
};

export type RoutedTool = {
  server: string;
  tool: Tool;
};

export type CreateTransport = (server: ServerConfig) => Transport;

const clientInfo = { name: "mcp-playground-agent", version: "0.1.0" };

// One MCP client per server: a Client holds exactly one connection.
// Streamable HTTP is the transport for remote servers like the blog.
const httpTransport: CreateTransport = (server) => new StreamableHTTPClientTransport(new URL(server.url));

export class ServerConnectionError extends Error {}

export class McpConnections {
  readonly servers: ConnectedServer[];
  private readonly routes = new Map<string, { server: ConnectedServer; tool: Tool }>();

  constructor(servers: ConnectedServer[]) {
    this.servers = servers;
    // Tool names are only unique within one server. The LLM sees a single flat
    // list of tools, so to route its call back to the right server each name
    // must be unique across all of them; we refuse to start otherwise.
    for (const server of servers) {
      for (const tool of server.tools) {
        const existing = this.routes.get(tool.name);
        if (existing) {
          throw new ServerConnectionError(
            `Tool name "${tool.name}" is offered by both "${existing.server.config.name}" and ` +
              `"${server.config.name}". Tool names must be unique across servers.`,
          );
        }
        this.routes.set(tool.name, { server, tool });
      }
    }
  }

  get tools(): RoutedTool[] {
    return [...this.routes.values()].map(({ server, tool }) => ({ server: server.config.name, tool }));
  }

  find(name: string): RoutedTool | undefined {
    const route = this.routes.get(name);
    return route && { server: route.server.config.name, tool: route.tool };
  }

  // Sends tools/call to the server that owns the tool. A failure the tool
  // itself reports comes back as a normal result with `isError: true`; only
  // protocol or transport failures (unknown tool, server down, timeout) throw.
  async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const route = this.routes.get(name);
    if (!route) {
      throw new Error(`No connected server offers a tool named "${name}".`);
    }
    return route.server.client.callTool({ name, arguments: args });
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.servers.map(({ client }) => client.close()));
  }
}

export async function connectServers(
  configs: ServerConfig[],
  createTransport: CreateTransport = httpTransport,
): Promise<McpConnections> {
  const servers: ConnectedServer[] = [];
  try {
    for (const config of configs) {
      servers.push(await connectServer(config, createTransport));
    }
    return new McpConnections(servers);
  } catch (error) {
    await Promise.allSettled(servers.map(({ client }) => client.close()));
    throw error;
  }
}

async function connectServer(config: ServerConfig, createTransport: CreateTransport): Promise<ConnectedServer> {
  // `mode: "auto"` first probes the server with `server/discover` and speaks
  // the 2026-07-28 revision (no initialize handshake, no session) when the
  // server offers it, as the blog does. A server that only knows the 2025
  // revisions gets the classic `initialize` handshake instead. Without this
  // option the SDK always uses the 2025 handshake.
  const client = new Client(clientInfo, { versionNegotiation: { mode: "auto" } });
  try {
    await client.connect(createTransport(config));
  } catch (error) {
    await client.close().catch(() => {});
    const hint = config.hint ? ` ${config.hint}` : "";
    throw new ServerConnectionError(
      `Could not connect to the MCP server "${config.name}" at ${config.url}: ${errorMessage(error).replace(/\.$/, "")}.${hint}`,
    );
  }

  try {
    // Tool discovery. Called without a cursor, listTools() follows the
    // server's `nextCursor` pages itself and returns the full list.
    const { tools } = await client.listTools();
    return { config, client, tools };
  } catch (error) {
    await client.close().catch(() => {});
    throw new ServerConnectionError(
      `Connected to "${config.name}" but could not list its tools: ${errorMessage(error)}`,
    );
  }
}

export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  // Network errors hide the useful part (e.g. ECONNREFUSED) in `cause`.
  let message = error.message;
  for (let cause = error.cause; cause instanceof Error; cause = cause.cause) {
    if (!message.includes(cause.message)) {
      message += ` (${cause.message})`;
    }
  }
  return message;
}

// Joins the text blocks of a tool result: that text is what the model reads.
// Other block types (images, audio, resources) are named but not forwarded.
export function resultText(result: CallToolResult): string {
  const parts = result.content.map((block) => (block.type === "text" ? block.text : `[${block.type} content]`));
  if (parts.length === 0 && result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent);
  }
  return parts.join("\n");
}

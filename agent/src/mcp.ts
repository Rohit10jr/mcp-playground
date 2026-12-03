import {
  Client,
  ResourceNotFoundError,
  StreamableHTTPClientTransport,
  UriTemplate,
  type CallToolResult,
  type FetchLike,
  type GetPromptResult,
  type OAuthClientProvider,
  type Prompt,
  type ReadResourceResult,
  type Resource,
  type ResourceTemplateType,
  type Tool,
} from "@modelcontextprotocol/client";
import type { ServerConfig } from "./servers.ts";
import { LoginRequiredError, type McpOAuthProvider } from "./oauth.ts";
import { prefixedToolName } from "./tools.ts";

// A tool as the agent offers it: `name` is what the model sees and calls
// (`blog__list_posts`), `tool` is the server's own definition, whose
// `tool.name` (`list_posts`) is what goes into tools/call.
export type RoutedTool = {
  name: string;
  server: string;
  tool: Tool;
};

export type ConnectedServer = {
  config: ServerConfig;
  client: Client;
  // Every tool the server offers, and the ones passed on to the model.
  available: Tool[];
  tools: RoutedTool[];
  warnings: string[];
  // Whether requests carry an OAuth access token. A server configured for
  // OAuth that never asked for a login (the blog with auth off) has none.
  loggedIn?: boolean;
};

// `loginRequired`: the server needs a login the host could not do now.
export type ServerFailure = { name: string; message: string; loginRequired?: boolean };

// A prompt as the user names it in /prompt: `name` is `blog__draft_post`,
// `prompt.name` (`draft_post`) is what goes into prompts/get.
export type RoutedPrompt = {
  name: string;
  server: string;
  prompt: Prompt;
};

// What one server answered to a list request. A server that does not offer
// the capability is not an error, just nothing to list.
export type Listing<T> =
  | { server: string; status: "ok"; items: T }
  | { server: string; status: "unsupported" }
  | { server: string; status: "failed"; message: string };

export type ResourceListing = { resources: Resource[]; templates: ResourceTemplateType[] };

// A failure to show to the user as it is: no stack trace, no retry.
export class CommandError extends Error {}

export type CreateTransport = (server: ServerConfig, authProvider?: OAuthClientProvider) => StreamableHTTPClientTransport;

// How the host does OAuth. The protocol steps are the SDK's and the same
// everywhere; what differs between hosts is where logins are stored
// (`provider`) and how a person logs in (`login`): the terminal agent opens
// the browser and waits on a local port (oauth-terminal.ts), the web agent
// cannot wait inside a request and throws LoginRequiredError instead.
export type OAuthHandler = {
  provider(config: ServerConfig): McpOAuthProvider;
  login(
    config: ServerConfig,
    provider: McpOAuthProvider,
    transport: StreamableHTTPClientTransport,
    authorizationUrl: URL | undefined,
  ): Promise<void>;
};

export type ConnectOptions = {
  createTransport?: CreateTransport;
  // Needed when a server has `auth: "oauth"`.
  oauth?: OAuthHandler;
};

const clientInfo = { name: "mcp-playground-agent", version: "0.1.0" };

// One MCP client per server: a Client holds exactly one connection.
// Streamable HTTP is the transport for remote servers like the blog and
// Notion. A given `fetch` replaces the global one for every request the
// transport makes, OAuth requests included (used for --verbose).
export function httpTransports(fetch?: FetchLike): CreateTransport {
  return (server, authProvider) =>
    new StreamableHTTPClientTransport(new URL(server.url), {
      ...(authProvider ? { authProvider } : {}),
      ...(fetch ? { fetch } : {}),
    });
}

export class ServerConnectionError extends Error {}

export class McpConnections {
  readonly servers: ConnectedServer[];
  // Servers that were configured but could not be used, with the reason.
  readonly failures: ServerFailure[];
  private readonly routes = new Map<string, { server: ConnectedServer; tool: RoutedTool }>();

  constructor(servers: ConnectedServer[], failures: ServerFailure[] = []) {
    this.servers = servers;
    this.failures = failures;
    // Routing: the model calls `notion__search`; this map turns that back
    // into "send tools/call `search` to the notion server".
    for (const server of servers) {
      for (const tool of server.tools) {
        if (this.routes.has(tool.name)) {
          throw new ServerConnectionError(`Two servers produce the tool name "${tool.name}"; server names must differ.`);
        }
        this.routes.set(tool.name, { server, tool });
      }
    }
  }

  get tools(): RoutedTool[] {
    return [...this.routes.values()].map(({ tool }) => tool);
  }

  find(name: string): RoutedTool | undefined {
    return this.routes.get(name)?.tool;
  }

  // Sends tools/call, with the server's own tool name, to the server that
  // owns the tool. A failure the tool itself reports comes back as a normal
  // result with `isError: true`; only protocol or transport failures
  // (unknown tool, server down, timeout) throw.
  async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const route = this.routes.get(name);
    if (!route) {
      throw new Error(`No connected server offers a tool named "${name}".`);
    }
    return route.server.client.callTool({ name: route.tool.tool.name, arguments: args });
  }

  // Resources and prompts are chosen by the host and the user, not the model,
  // so these are called from slash commands, never from the agent loop. A
  // server says in its capabilities (from server/discover or initialize)
  // whether it offers them at all.
  async listResources(): Promise<Listing<ResourceListing>[]> {
    return Promise.all(
      this.servers.map((server) =>
        listing(server, "resources", async () => {
          const [{ resources }, { resourceTemplates }] = await Promise.all([
            server.client.listResources(),
            server.client.listResourceTemplates(),
          ]);
          return { resources, templates: resourceTemplates };
        }),
      ),
    );
  }

  // resources/read goes only to the server that owns the URI: the one whose
  // resources/list names it, or whose URI template matches it.
  async readResource(uri: string): Promise<{ server: string; result: ReadResourceResult }> {
    const owner = await this.resourceOwner(uri);
    try {
      return { server: owner.config.name, result: await owner.client.readResource({ uri }) };
    } catch (error) {
      // The 2026-07-28 spec sends "not found" as -32602 with `data.uri`
      // (older servers: -32002); the SDK turns either into this class.
      if (error instanceof ResourceNotFoundError) {
        throw new CommandError(`"${owner.config.name}" has no resource ${uri}: ${error.message}`);
      }
      throw new CommandError(`Could not read ${uri} from "${owner.config.name}": ${errorMessage(error)}`);
    }
  }

  private async resourceOwner(uri: string): Promise<ConnectedServer> {
    const listings = await this.listResources();
    const usable = listings.filter((entry) => entry.status === "ok");
    if (usable.length === 0) {
      throw new CommandError("No connected server offers resources.");
    }
    const owner =
      usable.find(({ items }) => items.resources.some((resource) => resource.uri === uri)) ??
      usable.find(({ items }) => items.templates.some(({ uriTemplate }) => new UriTemplate(uriTemplate).match(uri)));
    if (!owner) {
      throw new CommandError(`No connected server lists ${uri} or a URI template that matches it. Type /resources.`);
    }
    return this.servers.find(({ config }) => config.name === owner.server)!;
  }

  async listPrompts(): Promise<Listing<RoutedPrompt[]>[]> {
    return Promise.all(
      this.servers.map((server) =>
        listing(server, "prompts", async () =>
          (await server.client.listPrompts()).prompts.map((prompt) => ({
            name: prefixedToolName(server.config.name, prompt.name),
            server: server.config.name,
            prompt,
          })),
        ),
      ),
    );
  }

  // Accepts the prefixed name (`blog__draft_post`), like the tools, or the
  // server's own name when only one server has a prompt by that name.
  async getPrompt(name: string, args: Record<string, string>): Promise<{ prompt: RoutedPrompt; result: GetPromptResult }> {
    const prompts = (await this.listPrompts()).flatMap((entry) => (entry.status === "ok" ? entry.items : []));
    const exact = prompts.find((prompt) => prompt.name === name);
    const bare = prompts.filter(({ prompt }) => prompt.name === name);
    if (!exact && bare.length > 1) {
      throw new CommandError(
        `Several servers have a prompt "${name}": ${bare.map((prompt) => prompt.name).join(", ")}. Use the full name.`,
      );
    }
    const prompt = exact ?? bare[0];
    if (!prompt) {
      throw new CommandError(`No connected server offers a prompt "${name}". Type /prompts.`);
    }
    const server = this.servers.find(({ config }) => config.name === prompt.server)!;
    try {
      // The server checks the arguments; missing or invalid ones come back
      // as a -32602 protocol error, which ends up here.
      return { prompt, result: await server.client.getPrompt({ name: prompt.prompt.name, arguments: args }) };
    } catch (error) {
      throw new CommandError(`"${prompt.server}" could not give the prompt ${prompt.name}: ${errorMessage(error)}`);
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.servers.map(({ client }) => client.close()));
  }
}

// Connects to every configured server, one after another (a login may need
// the person at the keyboard). A server that cannot be used is reported in
// `failures` and skipped, so one server being down or a login being
// cancelled does not stop the agent from working with the others. Only when
// no server connects at all is that an error.
export async function connectServers(configs: ServerConfig[], options: ConnectOptions = {}): Promise<McpConnections> {
  const servers: ConnectedServer[] = [];
  const failures: ServerFailure[] = [];
  for (const config of configs) {
    try {
      servers.push(await connectServer(config, options));
    } catch (error) {
      failures.push({
        name: config.name,
        message: errorMessage(error),
        ...(error instanceof LoginRequiredError ? { loginRequired: true } : {}),
      });
    }
  }
  if (servers.length === 0) {
    throw new ServerConnectionError(failures.map(({ message }) => message).join("\n") || "No MCP servers are configured.");
  }
  return new McpConnections(servers, failures);
}

// Connects to one server and lists its tools. Throws ServerConnectionError,
// or LoginRequiredError when the host's login step cannot run now.
export async function connectServer(config: ServerConfig, options: ConnectOptions): Promise<ConnectedServer> {
  const createTransport = options.createTransport ?? httpTransports();
  if (config.auth === "none") {
    return listServerTools(config, await openClient(config, () => createTransport(config)));
  }

  const oauth = options.oauth;
  if (!oauth) {
    throw new ServerConnectionError(`"${config.name}" needs OAuth, but no OAuth settings were given.`);
  }
  const provider = oauth.provider(config);
  // With stored, valid tokens this first attempt simply succeeds.
  let transport: StreamableHTTPClientTransport | undefined;
  let client: Client;
  try {
    client = await openClient(config, () => (transport = createTransport(config, provider)));
  } catch (error) {
    // Only a 401 that the SDK could not settle with stored or refreshed
    // tokens leaves an authorization URL behind (or, for a provider that
    // may not start logins, the loginRequired flag): a person has to log
    // in. Any other failure (server down, DNS) is reported as it is.
    const authorizationUrl = provider.takeAuthorizationUrl();
    if ((!authorizationUrl && !provider.loginRequired) || !transport) {
      throw error;
    }
    try {
      await oauth.login(config, provider, transport, authorizationUrl);
    } catch (loginError) {
      if (loginError instanceof LoginRequiredError) {
        throw loginError;
      }
      throw new ServerConnectionError(`Could not log in to "${config.name}": ${errorMessage(loginError)}`);
    }
    // A started transport cannot be reused, so connect again on a fresh one.
    // The tokens are in the provider now.
    client = await openClient(config, () => createTransport(config, provider));
  }
  return { ...(await listServerTools(config, client)), loggedIn: provider.tokens() !== undefined };
}

// Step 6 of the login (see oauth.ts) for a host whose browser comes back in
// a later request: `params` are the callback's query parameters, `provider`
// was built with the pending login. finishAuth checks `iss` against the
// authorization server found by discovery, then exchanges the code (with the
// PKCE verifier) and hands the tokens to the provider's store. The host must
// have compared `state` first; the SDK does not.
export async function finishLogin(
  config: ServerConfig,
  provider: McpOAuthProvider,
  params: URLSearchParams,
  createTransport: CreateTransport = httpTransports(),
): Promise<void> {
  await createTransport(config, provider).finishAuth(params);
}

async function openClient(config: ServerConfig, createTransport: () => StreamableHTTPClientTransport): Promise<Client> {
  // `mode: "auto"` first probes the server with `server/discover` and speaks
  // the 2026-07-28 revision (no initialize handshake, no session) when the
  // server offers it, as the blog does. A server that only knows the 2025
  // revisions gets the classic `initialize` handshake instead. Without this
  // option the SDK always uses the 2025 handshake.
  const client = new Client(clientInfo, { versionNegotiation: { mode: "auto" } });
  try {
    await client.connect(createTransport());
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    const hint = config.hint ? ` ${config.hint}` : "";
    throw new ServerConnectionError(
      `Could not connect to the MCP server "${config.name}" at ${config.url}: ${errorMessage(error).replace(/\.$/, "")}.${hint}`,
    );
  }
}

async function listServerTools(config: ServerConfig, client: Client): Promise<ConnectedServer> {
  try {
    // Tool discovery. Called without a cursor, listTools() follows the
    // server's `nextCursor` pages itself and returns the full list.
    const { tools: available } = await client.listTools();
    const { offered, warnings } = filterTools(config, available);
    return { config, client, available, tools: nameTools(config.name, offered), warnings };
  } catch (error) {
    await client.close().catch(() => {});
    throw new ServerConnectionError(`Connected to "${config.name}" but could not use its tools: ${errorMessage(error)}`);
  }
}

// The allow-list. Every tool's name, description and input schema is sent to
// the model with every request, and a large server can offer dozens of
// tools: thousands of tokens per request before you have typed a word, which
// on a free tier quickly hits the tokens-per-minute limit. Offering only the
// tools you need keeps requests small and helps the model pick the right one.
export function filterTools(config: ServerConfig, available: Tool[]): { offered: Tool[]; warnings: string[] } {
  if (!config.allowedTools) {
    return { offered: available, warnings: [] };
  }
  const names = new Set(available.map((tool) => tool.name));
  const unknown = config.allowedTools.filter((name) => !names.has(name));
  const warnings = unknown.length
    ? [
        `The tool allow-list for "${config.name}" names tools the server does not offer: ${unknown.join(", ")}. ` +
          `Available: ${[...names].join(", ") || "(none)"}.`,
      ]
    : [];
  return { offered: available.filter((tool) => config.allowedTools!.includes(tool.name)), warnings };
}

// Gives each tool its prefixed name. Within one server two names can still
// end up equal after sanitizing or cutting to Groq's length limit; then the
// model could not tell them apart, so the server is refused with the reason.
export function nameTools(server: string, tools: Tool[]): RoutedTool[] {
  const byName = new Map<string, RoutedTool>();
  for (const tool of tools) {
    const name = prefixedToolName(server, tool.name);
    const existing = byName.get(name);
    if (existing) {
      throw new ServerConnectionError(
        `The tools "${existing.tool.name}" and "${tool.name}" of "${server}" both become "${name}" for the model. ` +
          "Leave one of them out with the server's tool allow-list.",
      );
    }
    byName.set(name, { name, server, tool });
  }
  return [...byName.values()];
}

async function listing<T>(
  server: ConnectedServer,
  capability: "resources" | "prompts",
  list: () => Promise<T>,
): Promise<Listing<T>> {
  const name = server.config.name;
  if (!server.client.getServerCapabilities()?.[capability]) {
    return { server: name, status: "unsupported" };
  }
  try {
    return { server: name, status: "ok", items: await list() };
  } catch (error) {
    return { server: name, status: "failed", message: errorMessage(error) };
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

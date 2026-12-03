# agent

A terminal AI agent that works with several MCP servers at once: the blog's MCP server, and optionally Notion's hosted MCP server, which is protected by OAuth. GroqCloud provides the LLM; the official MCP TypeScript SDK (v2) provides the MCP client and the OAuth protocol steps. The agent loop is written by hand, with no agent framework, so every step is visible in `src/`.

> Built in milestones 4 and 5 and tested **without a real Groq key and without a Notion account**: the tests replace Groq with a scripted stand-in and Notion with an in-process fake OAuth server. The MCP side was checked end to end against the running blog. Against the real Notion server, everything up to the browser login was checked (discovery, client registration, the authorization URL); the login itself and everything after it happens for the first time on your machine. See [Connecting Notion](#connecting-notion).

## What it is in MCP terms

- **Host**: this program. It owns the conversation, the LLM and the user, and decides what to run.
- **Client**: inside the host, one MCP client per server (`src/mcp.ts`). It connects over Streamable HTTP, lists the server's tools and sends `tools/call`.
- **Servers**: the blog's `/api/mcp` endpoint, which offers six tools (`list_posts`, `search_posts`, `get_post`, `create_post`, `update_post`, `delete_post`), and, when configured, Notion's `https://mcp.notion.com/mcp`, which needs an OAuth login (`src/oauth.ts`).

**The LLM never speaks MCP.** The host translates the MCP tools into Groq's function-tool format (`src/tools.ts`); the model answers with a request to call a function by name; the host routes that call to the MCP server that owns the tool (the name's prefix says which, see [Working with several servers](#working-with-several-servers)), then hands the result back to the model as a `tool` message.

```
 you> delete my post about MCP
   |
   v
 +------------------- host (src/loop.ts) ---------------------+
 |                                                             |
 |  messages + tools ---> LLM (Groq) ---> reply                |
 |        ^                                 |                  |
 |        |                     tool_calls? |                  |
 |        |                   no  <---------+---------> yes    |
 |        |                   |                          |     |
 |        |              final answer       for each call:     |
 |        |                   |             - parse arguments  |
 |        |                   v             - ask the user if  |
 |        |               agent> ...          destructive      |
 |        |                                 - MCP tools/call --+--> blog or Notion MCP server
 |        |                                         |          |
 |        +---- append a `tool` message <-----------+          |
 |              with the result text                           |
 |   (stops after 8 LLM calls without a final answer)          |
 +-------------------------------------------------------------+
```

## Set up and run

Requires Node.js 22.18 or newer: `npm start` runs the TypeScript files directly with Node's built-in type stripping (no build step) and loads `.env.local` with `--env-file-if-exists`.

1. Get a Groq API key at https://console.groq.com/keys.
2. Put it in `agent/.env.local` (ignored by Git, never commit it):

   ```bash
   cd agent
   cp .env.example .env.local
   # edit .env.local and set GROQ_API_KEY=...
   ```

3. Start the blog in another terminal:

   ```bash
   cd blog
   npm install
   npm run dev
   ```

4. Install and start the agent:

   ```bash
   cd agent
   npm install
   npm start
   ```

One message without the chat (prints the answer and exits):

```bash
npm start -- "list my posts"
npm start -- --prompt "list my posts"
npm start -- --yes "delete the post titled Draft"   # approve confirmations up front
npm start -- --verbose "list my posts"              # show the raw traffic
```

In the chat, `/tools` lists the tools again and `/exit`, Ctrl+D or Ctrl+C quits. `npm start -- --logout` deletes stored OAuth logins (see [Connecting Notion](#connecting-notion)).

## Configuration

| Variable                | Default                         | Meaning                                                          |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------- |
| `GROQ_API_KEY`          | none (required)                 | Your Groq API key                                                |
| `GROQ_MODEL`            | `openai/gpt-oss-20b`            | Groq model; it must support tool use                             |
| `BLOG_MCP_URL`          | `http://localhost:3000/api/mcp` | The blog's MCP endpoint                                          |
| `BLOG_TOOLS`            | unset (all tools)               | Comma-separated blog tools to offer the model                    |
| `NOTION_MCP_URL`        | unset (Notion not used)         | `https://mcp.notion.com/mcp` to connect Notion                   |
| `NOTION_TOOLS`          | unset (all tools)               | Comma-separated Notion tools to offer the model                  |
| `OAUTH_CALLBACK_PORT`   | `8765`                          | Local port the browser returns to after an OAuth login           |
| `OAUTH_TIMEOUT_SECONDS` | `300`                           | How long to wait for the browser login before skipping the server |
| `AGENT_VERBOSE`         | unset                           | `1` is the same as `--verbose`                                   |

The servers the agent knows are a list in `src/config.ts` (`KNOWN_SERVERS`): each entry has a name, the variable holding its URL, the variable holding its tool allow-list, and `auth: "none"` or `"oauth"`. A server is used when its URL is set or it has a default URL, so a third server is one more entry there.

## Example prompts

- `list my posts`
- `find posts about mcp and show me the newest one`
- `write a short post titled "Hello from the agent" tagged agent`
- `add the tag "draft" to my post about MCP`
- `delete the post titled "Hello from the agent"`

With Notion connected, see the example prompts in [Connecting Notion](#connecting-notion).

## What the printed lines mean

At start the agent prints the model, each connected server with the MCP protocol revision it negotiated, any server it had to skip, and, per server, how many tools it offers the model, roughly what their definitions cost on every request, and each tool (under the name the model sees) with whether it asks for confirmation:

```
Model: openai/gpt-oss-20b (Groq)
Connected MCP servers:
  blog  http://localhost:3000/api/mcp  (MCP 2026-07-28, server blog 0.1.0)
Tools:
  blog: 6 of 6 tools offered, tool definitions ~735 tokens (2939 chars; approximate, chars/4)
    blog__list_posts    runs without asking
    ...
    blog__delete_post   asks for confirmation
  Sent with every LLM request: tool definitions ~735 tokens (2939 chars; approximate, chars/4).
```

While it works, every tool call the model asks for is shown:

| Line                                         | Meaning                                                         |
| -------------------------------------------- | --------------------------------------------------------------- |
| `  -> blog__get_post {"id":"..."}`            | the model called `blog__get_post`; the host sends `tools/call` for `get_post` to the `blog` server with these arguments |
| `  <- blog__get_post: {...}`                  | the tool's result text (one line, cut at 200 characters), which goes back to the model |
| `  <- blog__get_post (tool error): ...`       | the tool ran but reported a failure (`isError: true`); the model sees it and can recover |
| `  -- blog__delete_post declined, not called` | you answered no; the model is told you declined                 |
| `  !! blog__list_posts failed: ...`           | the call itself failed (bad JSON arguments, unknown tool, server down); the model is told |
| `agent> ...`                                 | the model's final answer                                        |

With `--verbose` (or `AGENT_VERBOSE=1`) the agent also prints, as JSON, each request sent to the LLM (the whole message list and the tool definitions), each reply from the LLM (including its `tool_calls`), each MCP `tools/call` (with the server's own tool name) and each full result, plus every HTTP request it makes: the OAuth discovery documents, client registration, token requests and the status of each MCP request. Access tokens, refresh tokens, client secrets, authorization codes, PKCE verifiers and `Authorization` header values are printed as `[redacted]`.

## The confirmation rule

Before calling a tool, the agent reads the tool's MCP annotations:

- `readOnlyHint: true`: runs without asking.
- otherwise, `destructiveHint: false`: runs without asking (the tool only adds, like `create_post`).
- otherwise (`destructiveHint: true`, or missing, since the spec's default is `true`): asks `Allow blog__delete_post {"id":"..."}? [y/N]`. Only `y` or `yes` approves.

The rule is the same for every server: the agent knows nothing Notion-specific. A Notion tool that marks itself read-only runs without asking; one that is destructive or says nothing asks first.

In one-shot mode the question is asked on the terminal; if stdin is not a terminal (a script or a pipe), it is declined unless you pass `--yes`, which approves every confirmation. A declined call is never sent; the model gets a message saying the user declined.

## Connecting Notion

Notion runs a hosted MCP server at `https://mcp.notion.com/mcp`. Its tools let the model search your workspace, fetch pages, and create and update pages (and more; the exact list is shown at startup, because the agent asks the server rather than knowing it in advance). It acts as **you**, with your Notion permissions, so the agent has to log in once through your browser with OAuth.

> **Not yet tested with a real Notion account.** During the build there was no Notion account, so this was checked against the real server only up to the browser step: the 401, discovery, client registration and the printed authorization URL all worked. The login itself, the token exchange, token refresh, Notion's tool list and annotations, and real tool calls have only been tested against the fake server in `tests/`. When you try it, please report back: whether the login finished, the `notion:` tools line printed at startup (tool count and token estimate), which tools asked for confirmation, and the full text of any error.

1. Uncomment one line in `agent/.env.local` (copy it from `.env.example` if needed):

   ```bash
   NOTION_MCP_URL=https://mcp.notion.com/mcp
   ```

2. Start the agent as usual (`npm start`). The first time, it prints:

   ```
   "notion" needs you to log in. Open this URL in your browser and allow access:

     https://mcp.notion.com/authorize?response_type=code&client_id=...&code_challenge=...&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Fcallback&state=...&scope=default&resource=https%3A%2F%2Fmcp.notion.com%2Fmcp

   Waiting up to 300 s for the browser to come back to http://127.0.0.1:8765/callback ...
   ```

   It also tries to open the URL in your browser; if nothing opens, copy it. Log in to Notion and allow access (Notion's consent screen was not seen during the build, so its exact wording is unknown). Notion sends the browser back to `http://127.0.0.1:8765/callback`, which the agent is listening on; the tab says "Logged in. You can close this tab" and the terminal continues with `Logged in to "notion".` and the tool list.

3. Tokens are stored in `agent/.tokens/notion.json` (ignored by Git, readable only by you, mode 0600). The next start uses them without the browser. When the access token expires, the agent uses the refresh token; only if that is rejected does it ask you to log in again.

4. To log out, delete the stored login: `npm start -- --logout` (it removes every file in `agent/.tokens/`). This only forgets the login on your computer; if Notion lists the agent among your connected apps, removing it there revokes it on Notion's side too (not checked during the build).

The browser step is the only interactive part. If you do not finish it within `OAUTH_TIMEOUT_SECONDS` (default 300), or cancel it, the agent prints `Skipped "notion": ...` and carries on with the blog.

Example prompts with both servers connected:

- `Create a Notion page called Project Ideas with three ideas`
- `Find my Notion page about X and turn it into a blog post`
- `Move my Notion page "Old notes" to the trash` (destructive, so it asks first if Notion marks the tool that way)

What the login messages mean:

- **`... different state ...`**: the browser came back with a `state` the agent did not send, so the answer was refused (it may be a forged link or an old tab). Start the agent again.
- **`Access was denied in the browser (access_denied)`**: you clicked Cancel / Deny. Start again to retry.
- **`No answer from the browser within N s`**: the login was not finished in time. Raise `OAUTH_TIMEOUT_SECONDS` if you need longer.
- **`Could not listen on 127.0.0.1:8765 ... (EADDRINUSE)`**: another program uses the port; set `OAUTH_CALLBACK_PORT` to a free one (the agent registers a new client for the new port).

## How the OAuth flow works

MCP servers that act on someone's account use OAuth 2.1: the agent never sees your Notion password, it gets a token that Notion issued for this program and this MCP server only. The SDK (`@modelcontextprotocol/client`) does the protocol steps; `src/oauth.ts` supplies storage, the browser step and the local callback, and `src/mcp.ts` (`connectServer`) puts them in order. The examples are Notion's real responses.

1. **Request without a token, 401.** The transport gets an `authProvider` (`AgentOAuthProvider`) and sends the first MCP request without a token. Notion answers:

   ```
   HTTP/2 401
   www-authenticate: Bearer realm="OAuth", resource_metadata="https://mcp.notion.com/.well-known/oauth-protected-resource/mcp", scope="default"
   ```

   "You need a token; this document says who issues them; ask for the `default` scope."

2. **Protected resource metadata (RFC 9728).** The SDK fetches that URL:

   ```json
   {"resource":"https://mcp.notion.com/mcp","authorization_servers":["https://mcp.notion.com"],"scopes_supported":["default"],"bearer_methods_supported":["header"],"resource_name":"Notion MCP (Beta)"}
   ```

   `authorization_servers` names who issues tokens; `resource` is the identifier the token will be bound to.

3. **Authorization server metadata (RFC 8414).** `https://mcp.notion.com/.well-known/oauth-authorization-server` lists the endpoints and features, among them:

   ```json
   {"issuer":"https://mcp.notion.com","authorization_endpoint":"https://mcp.notion.com/authorize","token_endpoint":"https://mcp.notion.com/token","registration_endpoint":"https://mcp.notion.com/register","code_challenge_methods_supported":["S256"],"token_endpoint_auth_methods_supported":["client_secret_basic","client_secret_post","none","private_key_jwt"],"grant_types_supported":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"],"authorization_response_iss_parameter_supported":true,"client_id_metadata_document_supported":true}
   ```

4. **Client registration.** Notion has never heard of this agent, so it needs a `client_id`. The 2026-07-28 spec prefers *Client ID Metadata Documents* (the client_id is an HTTPS URL where the client publishes its metadata), but that needs a public web address, which a command-line program on your laptop does not have. So the agent gives the SDK no client metadata URL, and the SDK falls back to **Dynamic Client Registration** (RFC 7591, deprecated in 2026-07-28 but still supported, and offered by Notion via `registration_endpoint`): the SDK POSTs `AgentOAuthProvider.clientMetadata` to `/register`: client name `mcp-playground agent`, redirect URI `http://127.0.0.1:8765/callback`, `token_endpoint_auth_method: none` (a public client: a program on a laptop cannot keep a secret), grant types `authorization_code` and `refresh_token`. The answer, with the new `client_id`, is saved through `saveClientInformation` and reused on later starts.

5. **Authorization URL with PKCE and state.** The SDK creates a PKCE pair: a random `code_verifier` that stays in memory (`saveCodeVerifier`) and its SHA-256 hash, the `code_challenge`, which goes in the URL. `AgentOAuthProvider.state()` adds a random `state`. The URL also carries `resource=https://mcp.notion.com/mcp` (RFC 8707), so the token Notion issues is only valid for this MCP server. The SDK hands the URL to `redirectToAuthorization`, and `client.connect()` fails with `UnauthorizedError`.

6. **The browser step** (`logInWithBrowser`, `listenForCallback`). The agent starts a one-shot web server on `127.0.0.1:8765`, prints the URL and tries to open it (`openInBrowser`). A loopback redirect is the standard way for native apps (RFC 8252): nothing outside your computer can reach it. You log in; Notion redirects to `http://127.0.0.1:8765/callback?code=...&state=...&iss=https://mcp.notion.com`. The listener checks `state` (the SDK does not), answers with "you can close this tab" and shuts down.

7. **Token exchange.** `transport.finishAuth(params)` checks `iss` against the issuer found in step 3 (RFC 9207, a defence against mix-up attacks; Notion advertises `authorization_response_iss_parameter_supported`), then POSTs the `code` and the `code_verifier` to `/token`. Notion hashes the verifier and compares it with the challenge from step 5: whoever intercepted only the code cannot use it. The tokens are saved through `saveTokens`.

8. **Connect again.** A started transport cannot be reused, so `connectServer` connects on a fresh one; every request now carries `Authorization: Bearer <access token>`.

**What is stored and why** (`src/token-store.ts`, `agent/.tokens/<server>.json`, mode 0600 in a 0700 directory): the server URL (a file for another URL is ignored), the client registration (so the agent does not register a new client on every start) and the tokens (so you do not log in every time). The PKCE verifier, `state` and discovery results only matter during one login and stay in memory.

**Expiry and refresh.** The SDK does not track expiry times; it sends the stored access token, and when the server answers 401 again it trades the refresh token for a new access token at `/token` (`grant_type=refresh_token`), saves it and retries once. If the refresh token is rejected (`invalid_grant`), the SDK calls `invalidateCredentials("tokens")` and starts over at step 5, so you see the login URL again.

## Working with several servers

- **One client per server.** `connectServers` (`src/mcp.ts`) connects to every configured server one after another (a login may need you at the keyboard). A server that cannot be reached, or whose login is not finished, is reported as `Skipped "<name>": ...` and the agent continues with the others. Only when no server connects does it stop.
- **Prefixed tool names.** Tool names are only unique within one server, but the model sees one flat list. So every tool is offered as `<server>__<tool>`: `blog__create_post`, `notion__<tool>`, always, even with one server. Two servers can never collide, the model can tell which service a tool belongs to (the system prompt explains the prefix and names the connected servers), and you can see the routing in every `->` line. Groq allows letters, digits, `_` and `-` in function names, up to 64 characters, so other characters become `_` and longer names are cut at 64. If two tools of one server end up with the same name that way, that server is refused with a message naming both tools; leave one out with its allow-list.
- **Routing.** When the model calls `notion__search`, `McpConnections.callTool` looks the name up and sends `tools/call` with the server's own name (`search`) to the notion server. `--verbose` shows both names.
- **Filtering.** Every tool's name, description and input schema is sent to the model with **every** request. A server with many tools can cost thousands of tokens per request before you have typed anything, and Groq's free tier limits tokens per minute, so a large tool list leads to `429` rate-limit errors and slower, less accurate tool choice. `BLOG_TOOLS` and `NOTION_TOOLS` take a comma-separated list of the server's own tool names (without the prefix); unset means all tools. At startup and in `/tools` the agent prints, per server, how many tools are offered out of how many are available and the approximate size of their definitions (characters, and tokens estimated as characters / 4; the real count depends on the model). A name in an allow-list that the server does not offer produces a warning listing the available names.

  Advice: connect Notion once without `NOTION_TOOLS` to see its tools and their cost, then keep only the few you use (for example the search, fetch and create/update tools) in `.env.local`. If you hit rate limits with both servers, also trim `BLOG_TOOLS`.

## Troubleshooting

- **`Could not connect to the MCP server "blog" ...`**: the blog is not running or `BLOG_MCP_URL` is wrong. Start it with `npm run dev` in `blog/`. With Notion also configured, the agent prints `Skipped "blog": ...` and carries on with Notion alone; it only stops when no server connects.
- **`Skipped "notion": Could not log in ...`**: see [Connecting Notion](#connecting-notion) for each message.
- **`GROQ_API_KEY is not set`**: create `agent/.env.local` from `.env.example` and set the key. The line `.env.local not found. Continuing without it.` comes from Node and only means the file is missing.
- **`Groq rejected the API key (401)`**: the key is wrong or revoked.
- **`Groq rate limit reached (429) ...`**: the free tier limits requests and tokens per minute. The Groq SDK already retried twice; wait the time shown and try again, or use a smaller model.
- **The model answers without using tools, or calls them badly**: try another tool-capable model with `GROQ_MODEL`, for example `openai/gpt-oss-120b` or `llama-3.3-70b-versatile`. The GPT-OSS models do not make parallel tool calls; the agent runs several calls from one reply one after another anyway.

## Develop

```bash
npm test           # Vitest: scripted LLM + real MCP client against an in-process MCP server
npm run lint       # ESLint
npm run typecheck  # tsc --noEmit
```

The tests use no network and no key: the MCP servers run in-process through the SDK's `createMcpHandler`, and the transport's `fetch` calls them directly. `tests/oauth-server.ts` is a fake OAuth-protected server shaped like Notion's (discovery documents, `/register`, `/authorize`, `/token` with PKCE checks and refresh, an MCP endpoint that answers 401 without a valid token); the only real socket is the agent's own callback listener on 127.0.0.1, which a test "browser" function calls.

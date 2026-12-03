# agent

> A web version of this agent, the same core running in a serverless Next.js app behind a login, is in [`../web-agent/`](../web-agent/README.md).

A terminal AI agent that works with several MCP servers at once: the blog's MCP server, and optionally Notion's hosted MCP server, which is protected by OAuth. GroqCloud provides the LLM; the official MCP TypeScript SDK (v2) provides the MCP client and the OAuth protocol steps. The agent loop is written by hand, with no agent framework, so every step is visible in `src/`. `npm run compare` sets that loop beside Groq's built-in MCP support, where Groq's servers are the MCP client instead (see [Two places the MCP client can live](#two-places-the-mcp-client-can-live)).

> Built in milestones 4 and 5 and tested **without a real Groq key and without a Notion account**: the tests replace Groq with a scripted stand-in and Notion with an in-process fake OAuth server. The MCP side was checked end to end against the running blog. Against the real Notion server, everything up to the browser login was checked (discovery, client registration, the authorization URL); the login itself and everything after it happens for the first time on your machine. See [Connecting Notion](#connecting-notion).

## What it is in MCP terms

- **Host**: this program. It owns the conversation, the LLM and the user, and decides what to run.
- **Client**: inside the host, one MCP client per server (`src/mcp.ts`). It connects over Streamable HTTP, lists the server's tools and sends `tools/call`; for the slash commands it also lists and reads resources and gets prompts.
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

In the chat, `/help` lists the slash commands (see [Resources and prompts: slash commands](#resources-and-prompts-slash-commands)), `/tools` lists the tools again and `/exit`, Ctrl+D or Ctrl+C quits. `npm start -- --logout` deletes stored OAuth logins (see [Connecting Notion](#connecting-notion)).

## Configuration

| Variable                | Default                         | Meaning                                                          |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------- |
| `GROQ_API_KEY`          | none (required)                 | Your Groq API key                                                |
| `GROQ_MODEL`            | `openai/gpt-oss-20b`            | Groq model; it must support tool use                             |
| `BLOG_MCP_URL`          | `http://localhost:3000/api/mcp` | The blog's MCP endpoint                                          |
| `BLOG_TOOLS`            | unset (all tools)               | Comma-separated blog tools to offer the model                    |
| `BLOG_OAUTH_CLIENT_ID`  | unset (register automatically)  | A client_id created by hand at the blog's identity provider, for providers without Dynamic Client Registration (see [Connecting to the protected blog](#connecting-to-the-protected-blog)) |
| `NOTION_MCP_URL`        | unset (Notion not used)         | `https://mcp.notion.com/mcp` to connect Notion                   |
| `NOTION_TOOLS`          | unset (all tools)               | Comma-separated Notion tools to offer the model                  |
| `NOTION_OAUTH_CLIENT_ID` | unset (register automatically) | A client_id created by hand for Notion, if Notion ever needs one; works like `BLOG_OAUTH_CLIENT_ID` |
| `OAUTH_CALLBACK_PORT`   | `8765`                          | Local port the browser returns to after an OAuth login           |
| `OAUTH_TIMEOUT_SECONDS` | `300`                           | How long to wait for the browser login before skipping the server |
| `AGENT_VERBOSE`         | unset                           | `1` is the same as `--verbose`                                   |
| `PUBLIC_MCP_URL`        | unset                           | `npm run compare` only: a public MCP server URL (see [Two places the MCP client can live](#two-places-the-mcp-client-can-live)) |

The servers the agent knows are a list in `src/servers.ts` (`KNOWN_SERVERS`, shared with the web agent): each entry has a name, the variable holding its URL, the variable holding its tool allow-list, and `auth: "none"` or `"oauth"`. `"oauth"` means "ready to log in": the agent sends a token when it has one and starts a login only when the server answers 401, so the blog uses it too and works whether or not the blog requires a login. A server is used when its URL is set or it has a default URL, so a third server is one more entry there.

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

## Connecting to the protected blog

When the blog runs with `MCP_AUTH_ISSUER` set (see "Protecting the MCP server with OAuth" in [`blog/README.md`](../blog/README.md#protecting-the-mcp-server-with-oauth)), its MCP endpoint answers 401 until the agent sends a token. Nothing needs to be configured in the agent: the blog entry is an OAuth server like Notion, and the login starts on the first 401. With the blog open (no `MCP_AUTH_ISSUER`), no login happens and nothing is stored.

The steps are the ones in [How the OAuth flow works](#how-the-oauth-flow-works), with the blog as the resource server and its identity provider (locally, the development server from `npm run auth:dev` in `blog/`) as the authorization server:

1. 401 from `http://localhost:3000/api/mcp` with `resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"`.
2. That document names the authorization server (`http://127.0.0.1:9000` locally); the SDK reads its metadata.
3. The agent registers (Dynamic Client Registration) unless `BLOG_OAUTH_CLIENT_ID` is set.
4. The login URL carries PKCE (`code_challenge_method=S256`), a random `state`, and `resource=http://localhost:3000/api/mcp`: the token is requested for the blog's MCP endpoint only. The token request and every refresh send the same `resource`.
5. The browser step and token exchange, as for Notion. The startup line then says `(MCP 2026-07-28, server blog 0.1.0, logged in with OAuth)`.

The login is stored in `agent/.tokens/blog.json` (mode 0600). `npm start -- --logout` forgets it. A full local walkthrough with the expected output is in the blog README.

**A client_id created by hand.** Some identity providers have no Dynamic Client Registration. Then create a public client there (no client secret, PKCE, redirect URI `http://127.0.0.1:8765/callback`, or the port in `OAUTH_CALLBACK_PORT`) and put its id in `agent/.env.local`:

```bash
BLOG_OAUTH_CLIENT_ID=your-client-id
```

The agent then skips registration. The client_id belongs to one authorization server: the agent remembers which one on first use and refuses (with a message) if the blog later names another one, instead of quietly registering there. With the development server you can try this with `DEV_AUTH_CLIENT_ID=blog-agent` there and `BLOG_OAUTH_CLIENT_ID=blog-agent` here.

Plain `http://` works only for `localhost` and `127.0.0.1`: the SDK refuses to send credentials to a token endpoint without TLS anywhere else.

## How the OAuth flow works

MCP servers that act on someone's account use OAuth 2.1: the agent never sees your Notion password, it gets a token that Notion issued for this program and this MCP server only. The SDK (`@modelcontextprotocol/client`) does the protocol steps; `src/oauth.ts` supplies the `OAuthClientProvider` (shared with the web agent), `src/oauth-terminal.ts` the terminal's part (file storage, the browser step and the local callback), and `src/mcp.ts` (`connectServer`) puts them in order. The examples are Notion's real responses.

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

**What is stored and why** (`src/token-store.ts`, the file implementation of the `LoginStore` interface in `src/login-store.ts`; `agent/.tokens/<server>.json`, mode 0600 in a 0700 directory): the server URL (a file for another URL is ignored), the client registration (so the agent does not register a new client on every start) and the tokens (so you do not log in every time). The PKCE verifier, `state` and discovery results only matter during one login and stay in memory.

**Expiry and refresh.** The SDK does not track expiry times; it sends the stored access token, and when the server answers 401 again it trades the refresh token for a new access token at `/token` (`grant_type=refresh_token`), saves it and retries once. If the refresh token is rejected (`invalid_grant`), the SDK calls `invalidateCredentials("tokens")` and starts over at step 5, so you see the login URL again.

## Working with several servers

- **One client per server.** `connectServers` (`src/mcp.ts`) connects to every configured server one after another (a login may need you at the keyboard). A server that cannot be reached, or whose login is not finished, is reported as `Skipped "<name>": ...` and the agent continues with the others. Only when no server connects does it stop.
- **Prefixed tool names.** Tool names are only unique within one server, but the model sees one flat list. So every tool is offered as `<server>__<tool>`: `blog__create_post`, `notion__<tool>`, always, even with one server. Two servers can never collide, the model can tell which service a tool belongs to (the system prompt explains the prefix and names the connected servers), and you can see the routing in every `->` line. Groq allows letters, digits, `_` and `-` in function names, up to 64 characters, so other characters become `_` and longer names are cut at 64. If two tools of one server end up with the same name that way, that server is refused with a message naming both tools; leave one out with its allow-list.
- **Routing.** When the model calls `notion__search`, `McpConnections.callTool` looks the name up and sends `tools/call` with the server's own name (`search`) to the notion server. `--verbose` shows both names.
- **Filtering.** Every tool's name, description and input schema is sent to the model with **every** request. A server with many tools can cost thousands of tokens per request before you have typed anything, and Groq's free tier limits tokens per minute, so a large tool list leads to `429` rate-limit errors and slower, less accurate tool choice. `BLOG_TOOLS` and `NOTION_TOOLS` take a comma-separated list of the server's own tool names (without the prefix); unset means all tools. At startup and in `/tools` the agent prints, per server, how many tools are offered out of how many are available and the approximate size of their definitions (characters, and tokens estimated as characters / 4; the real count depends on the model). A name in an allow-list that the server does not offer produces a warning listing the available names.

  Advice: connect Notion once without `NOTION_TOOLS` to see its tools and their cost, then keep only the few you use (for example the search, fetch and create/update tools) in `.env.local`. If you hit rate limits with both servers, also trim `BLOG_TOOLS`.

## Resources and prompts: slash commands

Besides tools, an MCP server can offer **resources** (read-only data, such as the blog's `blog://posts/{id}`) and **prompts** (message templates, such as the blog's `draft_post`). What differs is who decides to use each one:

| Primitive | Who decides | How this agent uses it |
| --------- | ----------- | ---------------------- |
| tool      | the model   | offered to the model on every request; the model asks for a call and the loop runs it (`tools/call`) |
| resource  | the application (host) | never shown to the model as something to call; `/resources` lists them and `/read <uri>` adds one to the conversation as context (`resources/list`, `resources/templates/list`, `resources/read`) |
| prompt    | the user    | `/prompts` lists them and `/prompt <name> key=value ...` fetches one (`prompts/get`) and sends its messages to the model as your turn |

Lines that start with `/` are handled by the agent itself and never sent to the model as typed:

| Command | What it does |
| ------- | ------------ |
| `/help` | lists the commands |
| `/tools` | lists the tools the model can call, with their cost per request |
| `/resources` | lists, per server, its resources and its URI templates; a server that does not offer resources is shown as `does not offer resources` |
| `/read <uri>` | reads the resource from the server that lists it (or whose URI template matches) and adds its text to the conversation as a user message starting `Context from the resource <uri>`; prints its approximate size (characters / 4, like the tool definitions). It is sent with your next message, and with every later one, since the whole conversation goes with every request |
| `/prompts` | lists the prompts with their arguments, under prefixed names like the tools (`blog__draft_post`) |
| `/prompt <name> key=value ...` | gets the prompt from the server that owns it and runs its messages through the agent loop as your turn. Quote values with spaces: `topic="MCP resources"`. The server's own name (`draft_post`) also works while only one server has a prompt by that name |
| `/exit` | quits |

```
you> /resources
  blog: 1 resource
    blog://posts/7b6ea24b-b543-49fe-adb7-f3c6f5747037  Hello from MCP  (text/markdown)
  blog: 1 URI template (fill in the {...} part and /read it)
    blog://posts/{id}  Blog post: One blog post as Markdown: the title as a heading, a metadata line, then the content.
you> /read blog://posts/7b6ea24b-b543-49fe-adb7-f3c6f5747037
Added blog://posts/7b6ea24b-b543-49fe-adb7-f3c6f5747037 from "blog" to the conversation: ~32 tokens (125 chars; approximate, chars/4).
It is sent with your next message.
you> /prompts
  blog__draft_post  Draft a blog post: Ask the model to write a blog post on a topic, in an optional tone, and save it with create_post.
    topic (required)  What the post should be about
    tone              How it should sound, for example friendly, formal or playful
you> /prompt draft_post topic="why MCP prompts are user-controlled" tone=brief
Prompt blog__draft_post from "blog", sent as your message:
  user: Draft a blog post about: why MCP prompts are user-controlled Write it in a brief tone. Give it a short, ...
  -> blog__create_post {"content":"...","tags":["MCP","user-control","prompting"],"title":"Why MCP Prompts Are User‑Controlled"}
  <- blog__create_post: { "id": "ad3a481b-...", ... }
agent> Title: **Why MCP Prompts Are User‑Controlled** ...
```

Problems are printed as one line and the chat carries on: `"blog" has no resource blog://posts/nope: Post nope not found` (the server's `-32602` resource-not-found error), `No connected server offers resources.`, `"blog" could not give the prompt blog__draft_post: Invalid arguments for prompt draft_post: topic: ...` (the server rejected the arguments), `Unknown command /bogus. Type /help for the list.`

The parsing is in `src/commands.ts` (no I/O), the commands in `src/host-commands.ts`, and the MCP calls and routing in `McpConnections` (`src/mcp.ts`).

## Two places the MCP client can live

Everything above has **this program** as the MCP client: it connects to the server, lists the tools, and runs the loop that turns the model's tool requests into `tools/call`. Groq also offers the other arrangement, "remote MCP" in its Responses API: you send Groq the server's URL inside the request, and **Groq's servers** become the MCP client and run the loop. `npm run compare` (milestone 6) runs the same prompt both ways against the same server so you can see the difference.

```
 A. our loop (src/loop.ts): the MCP client is in this program

   MCP server  <== MCP (tools/list, tools/call) ==>  agent  <== chat completions, one per step ==>  Groq

 B. Groq built-in (src/builtin-mcp.ts): the MCP client is in Groq's servers

   agent  --- 1 request: prompt + server URL --->  Groq  <== MCP (tools/list, tools/call) ==>  MCP server
          <-- 1 reply: answer + what Groq did ---
```

- **A.** We connect, discover the tools, translate them into Groq's function format, send the conversation to Groq, run each tool call Groq asks for through our MCP client (asking you first when the tool may be destructive), and send the results back: one Groq request per step.
- **B.** One `POST https://api.groq.com/openai/v1/responses` with a tool of type `mcp`. We never contact the MCP server. Groq lists its tools, lets the model pick, calls them and loops, then returns the answer plus a record of what it did.

`groq-sdk` 1.6.0 has no Responses API, so `src/builtin-mcp.ts` calls the endpoint with `fetch` and a small hand-written type. The request it sends:

```json
{
  "model": "openai/gpt-oss-20b",
  "input": "Using read_wiki_structure, list the top-level topics of ...",
  "max_output_tokens": 1000,
  "tools": [{ "type": "mcp", "server_label": "deepwiki", "server_url": "https://mcp.deepwiki.com/mcp",
              "require_approval": "never", "allowed_tools": ["read_wiki_structure"] }]
}
```

The reply's `output` is a list of items in the order they happened. These were seen in real replies (trimmed copies are in `tests/fixtures/`):

| Item                   | What it tells you                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| `mcp_list_tools`       | the tools Groq's MCP client discovered (name, description, `input_schema`, `annotations`)           |
| `reasoning`            | the model's reasoning text (GPT-OSS models)                                                          |
| `mcp_call`             | one tool call Groq made: `name`, `arguments` (a JSON string), `output` (the result text), `status`   |
| `mcp_approval_request` | only with `require_approval: "always"`: the call Groq stopped before, waiting for your approval      |
| `message`              | the final answer, in `content[].text` of type `output_text`                                          |

plus `status` (`"completed"`) and `usage` (`input_tokens`, `output_tokens`, `total_tokens`). Groq echoes the tool entry back with the URL path replaced by `<redacted>`.

### Run it

The server has to be **public**: Groq's servers connect to it from their own network, so `localhost` (and private addresses) cannot work. The script refuses them for side B before sending anything; when Groq itself cannot use a URL it answers `424` with `external_connector_error`, for example `Error retrieving tool list from MCP server: 'blog'. Reason: restricted server URL` (seen for `http://localhost:3000/api/mcp`). Until the blog is deployed, try a public no-login server such as DeepWiki's:

```bash
npm run compare -- --url https://mcp.deepwiki.com/mcp --label deepwiki --tools read_wiki_structure \
  "Using read_wiki_structure, list the top-level topics of the GitHub repo expressjs/cors. Reply with at most 5 topic titles, comma-separated."
```

| Option                   | Meaning                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| `--url <url>`            | the MCP server; default `PUBLIC_MCP_URL` from `.env.local`                                    |
| `--label <name>`         | a short name for the server (default `remote`); our side prefixes tool names with it          |
| `--tools a,b`            | offer only these tools, on both sides (`allowed_tools` for Groq, the allow-list for us)       |
| `--only ours\|builtin`   | run one side only                                                                             |
| `--yes`                  | our side: approve tools that need confirmation. Without it they are declined: nobody to ask   |

Keep `--tools` small and prompts short: DeepWiki's other tools return long texts, and an early test without a tool list failed with `context_length_exceeded` because a tool result was too big for the model.

Real output of that command, run on 2026-12-03 without `--yes` (only npm's own header lines left out):

```
Model: openai/gpt-oss-20b (Groq)   MCP server: deepwiki  https://mcp.deepwiki.com/mcp
Prompt: Using read_wiki_structure, list the top-level topics of the GitHub repo expressjs/cors. Reply with at most 5 topic titles, comma-separated.

=== A. Our loop: this program is the MCP client =================
Tools (discovered by our MCP client):
  deepwiki: 1 of 3 tools offered, tool definitions ~90 tokens (359 chars; approximate, chars/4) (all 3 would be ~317 tokens)
    deepwiki__read_wiki_structure  asks for confirmation
  Sent with every LLM request: tool definitions ~90 tokens (359 chars; approximate, chars/4).
Allow deepwiki__read_wiki_structure {"repoName":"expressjs/cors"}? [y/N] no (pass --yes to approve)
  -- deepwiki__read_wiki_structure declined, not called
agent> I’m unable to fetch the topics because the `deepwiki__read_wiki_structure` tool wasn’t executed.
Let me know if you’d like me to try again.
  2 requests to Groq, 1122 tokens, 3.5 s (including connecting to the MCP server)

=== B. Groq built-in: Groq's servers are the MCP client =========
  Groq's MCP client discovered: read_wiki_structure
  -> read_wiki_structure {"repoName":"expressjs/cors"}  (called by Groq)
  <- read_wiki_structure: {"result":"Available pages for expressjs/cors:\n\n- 1 CORS Middleware Overview\n - 1.1 Installation and Basic Setup\n - 1.2 Simple Usage Examples\n- 2 Configuration Options\n - 2.1 Origin Configuratio... (781 chars)
agent> CORS Middleware Overview, Configuration Options, Implementation Patterns, Internal Architecture, Security Considerations
  1 request to Groq, 743 tokens (666 in, 77 out), 1.4 s

=== Side by side ================================================
                            A. our loop                  B. Groq built-in
  MCP client runs in        this program                 Groq's servers
  Requests we sent to Groq  2                            1
  MCP tool calls            0 (sent by us)               1 (sent by Groq)
  Tokens (Groq usage)       1122                         743
  Time                      3.5 s                        1.4 s
  Steps visible             each one, as it happens      afterwards, in the response
  Confirmation possible     yes, we ask before the call  not with require_approval never
```

This run shows the main difference in one go. DeepWiki's tools carry no annotations, so our confirmation rule treats `read_wiki_structure` as possibly destructive and asks; with nobody to answer, side A declined it and the model said so. Side B called the same tool without asking anyone, because we told Groq `require_approval: "never"`. With `--yes`, side A called the tool too and gave the same answer: `2 requests to Groq, 1024 tokens, 2.8 s` against side B's `1 request, 850 tokens, 2.3 s` in that run.

When the blog is deployed, run it again with your own URL (`--url https://<your-app>.vercel.app/api/mcp --label blog`, or set `PUBLIC_MCP_URL`) and a read-only prompt such as `list my posts`. The blog's tools do carry annotations, so side A will run `list_posts` without asking and ask only before `update_post` or `delete_post`, while side B, as written, would run any of them.

### The trade-offs

**Observed** means seen in the runs above (three real comparisons and four probe requests, one model, one server, on one day; timings vary from run to run). **Reasoning** is not measured here.

| Topic                                   | A. our loop                                                                                         | B. Groq built-in                                                                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| See each step                           | Observed: each tool call and result is printed as it happens; `--verbose` shows the raw traffic.    | Observed: you only see what the response reports, after it finished (tools listed, each call with arguments and output). You cannot inspect or change a call while it runs. |
| Ask a person before a destructive tool  | Observed: yes, we decide per call from the tool's annotations, and declining works.                 | Observed: with `require_approval: "never"` no one is asked. With `"always"` Groq stopped and returned an `mcp_approval_request` instead of calling; answering it needs a second request (not tried here). The decision is per server or tool list, not from the annotations, unless you write that logic. |
| Credentials, OAuth tokens               | Reasoning: they stay on your machine (`agent/.tokens/`), and only the MCP server sees them.          | Reasoning: they would have to go to Groq in the request (the tool entry has a `headers` field, seen echoed back as `null`), and Groq passes them on. An interactive OAuth login like Notion's has no place to happen. |
| Local or private servers                | Observed: anything this machine can reach, including `localhost` (that is how the blog is tested).  | Observed: refused; Groq answered `424 ... restricted server URL` for `localhost`. Only public servers work.             |
| Code you maintain                       | Observed: the loop, routing, tool translation and confirmation are about 330 non-comment lines (`loop.ts`, `mcp.ts`, `tools.ts`, `confirm.ts`), plus `oauth.ts` for logins. | Observed: the request is one `fetch` with one tool entry; `builtin-mcp.ts` is about 190 non-comment lines, mostly reading the reply and errors. |
| Round trips and time                    | Observed: one Groq request per step (2 for one tool call) plus our own MCP requests; 2.8–3.5 s.      | Observed: 1 request from us; Groq's MCP traffic happens inside it; 1.4–2.3 s. Reasoning: in A every extra tool step costs another round trip between your machine and Groq; in B the loop runs inside Groq, so the gap should grow with more steps. |
| Tokens                                  | Observed: 1024–1122 total, because the whole conversation is sent again on each step.               | Observed: 743–950 total for the same task (Groq counts the tool result as input too).                                   |
| Depending on one provider and a beta    | Reasoning: the loop is ours and uses plain chat completions with function tools, which many providers offer; swapping the LLM is a small change in `llm.ts`. | Reasoning: tied to Groq's Responses API and its MCP support, which the typed SDK does not cover yet and whose documentation could not be read during the build (see below). Other providers offer similar features with their own request shapes. |

In short: **B** is less code and fewer round trips for public, read-only, no-login servers. **A** is what you need when a person must approve actions, when the server is local or private, or when credentials must not leave your machine. Both use the same MCP server unchanged: the protocol does not care who the client is.

> Built and checked in milestone 6 against the real Groq API and the public DeepWiki server. Groq's documentation pages (`console.groq.com/docs/mcp`, `/docs/responses-api`) could not be reached from the build machine, so the request and reply shapes above come from `groq-sdk` (which has no Responses API types) and from the real replies, not from the docs. Neither an `mcp_call` that failed nor answering an `mcp_approval_request` was seen; the code reads a call's `error` field on the assumption that it exists.

## Troubleshooting

- **`Could not connect to the MCP server "blog" ...`**: the blog is not running or `BLOG_MCP_URL` is wrong. Start it with `npm run dev` in `blog/`. With Notion also configured, the agent prints `Skipped "blog": ...` and carries on with Notion alone; it only stops when no server connects.
- **`Skipped "notion": Could not log in ...`**: see [Connecting Notion](#connecting-notion) for each message.
- **The blog asks for a login you did not expect**: the blog runs with `MCP_AUTH_ISSUER` set. See [Connecting to the protected blog](#connecting-to-the-protected-blog).
- **`GROQ_API_KEY is not set`**: create `agent/.env.local` from `.env.example` and set the key. The line `.env.local not found. Continuing without it.` comes from Node and only means the file is missing.
- **`Groq rejected the API key (401)`**: the key is wrong or revoked.
- **`Groq rate limit reached (429) ...`**: the free tier limits requests and tokens per minute. The Groq SDK already retried twice; wait the time shown and try again, or use a smaller model.
- **The model answers without using tools, or calls them badly**: try another tool-capable model with `GROQ_MODEL`, for example `openai/gpt-oss-120b` or `llama-3.3-70b-versatile`. The GPT-OSS models do not make parallel tool calls; the agent runs several calls from one reply one after another anyway.

## Develop

```bash
npm test           # Vitest: scripted LLM + real MCP client against an in-process MCP server,
                   # recorded Groq Responses API replies for the compare script
npm run lint       # ESLint
npm run typecheck  # tsc --noEmit
```

The tests use no network and no key: the MCP servers run in-process through the SDK's `createMcpHandler`, and the transport's `fetch` calls them directly. `tests/oauth-server.ts` is a fake OAuth-protected server shaped like Notion's (discovery documents, `/register`, `/authorize`, `/token` with PKCE checks and refresh, an MCP endpoint that answers 401 without a valid token); the only real socket is the agent's own callback listener on 127.0.0.1, which a test "browser" function calls. `tests/blog-oauth.test.ts` shapes the same fake like the protected blog (`/api/mcp`, metadata only at the URL in the 401, no registration with a pre-registered client_id) and checks PKCE, `state` and the `resource` parameter in the authorization, token and refresh requests.

### Shared with the web agent

The web agent ([`../web-agent/`](../web-agent/README.md)) imports these files directly from `src/`, so there is one implementation of each: `loop.ts` (the loop, which can pause for a decision and resume: `continueTurn`), `mcp.ts` (connections, routing, `finishLogin`), `tools.ts`, `confirm.ts`, `llm.ts`, `oauth.ts` (the `OAuthClientProvider`), `login-store.ts` and `servers.ts`. These files import no terminal or file-system code; that lives in `main.ts`, `config.ts`, `oauth-terminal.ts` and `token-store.ts`. A change here is also a change to the web agent, so run its tests too (`npm test` in `web-agent/`).

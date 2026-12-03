# web-agent

The [terminal agent](../agent/README.md) as a web chat: a Next.js app, behind a password, that acts as an MCP host. It connects to the blog's MCP server and to Notion's hosted MCP server, runs the same tool-calling loop with Groq as the LLM, asks before destructive tools, and shows every step as it happens. It is meant to be deployed to Vercel as its own project, next to the blog.

The point of it (learning objective 10, where MCP fits in the wider agent ecosystem): the **same MCP host code** running in a serverless web app instead of a terminal, and what has to change when there is no long-lived process, no local disk, no `localhost` callback, a time limit per request, and the user sits in a browser.

> Built in milestone 9. Checked locally end to end with the real Groq API: login, listing, creating, updating (declined once, then approved) and deleting a blog post, the OAuth login to the protected blog with the development authorization server including a token refresh, and Notion up to its authorization page (no Notion account was available, so the Notion login itself and everything after it is **not verified**). Not deployed to Vercel: the deployment steps below are **not verified**.

## What it is in MCP terms

- **Host**: this app's server side. Each chat request builds the host anew: it reads the conversation from the request, opens one MCP client per server, runs the loop, and closes everything at the end.
- **Clients**: one MCP client per server per request (`agent/src/mcp.ts`, the same code as the terminal agent), over Streamable HTTP.
- **Servers**: the blog's `/api/mcp` and, when `NOTION_MCP_URL` is set, `https://mcp.notion.com/mcp`.
- **The browser** is not an MCP client. It only talks to this app (the Content-Security-Policy allows nothing else); the Groq key and the OAuth tokens never reach it.

```
 browser (chat page)                         web agent (Vercel function, Node.js)                    MCP servers
 ---------------------                       -------------------------------------                    -----------
 POST /api/chat  { history, message } -----> check session + Origin
                                             read encrypted login cookies
                                             connect to each server (per request) -------------------> blog /api/mcp
                                                                                    -------------------> Notion /mcp
                                             agent/src/loop.ts: Groq <-> tools/call
 <---- NDJSON: tool_call, tool_result, usage, answer | confirm, done { history }
 (keeps the history in sessionStorage)       closes the connections; keeps nothing
```

## What changes from the terminal agent

| | Terminal agent (`agent/`) | Web agent (`web-agent/`) |
|---|---|---|
| Process lifetime | One process for the whole chat; connects once at start | A function per request; connects to every server on each request and closes at the end (`lib/connections.ts`) |
| Conversation | In memory in the process | In the browser (React state + `sessionStorage`), sent with every request, checked with Zod and size-capped (`lib/conversation.ts`); the server adds its own system message |
| Where OAuth logins live | `agent/.tokens/<server>.json` (mode 0600) | An encrypted HTTP-only cookie per server, `wa_login_<server>` (JWE, `dir` + `A256GCM`, key derived from `SESSION_SECRET`), split into 3800-byte chunks when needed (`lib/oauth-cookies.ts`, `lib/sealed-cookies.ts`) |
| OAuth callback | A one-shot listener on `http://127.0.0.1:8765/callback` while the terminal waits | A route of the app, `GET /api/oauth/callback`; the login in progress (PKCE verifier, `state`, discovery) waits in an encrypted cookie, `wa_pending_<server>`, for up to 10 minutes |
| Starting a login | Automatic on the first 401 | Only the **Connect** button starts one; chat and status requests never register a client or start a login, they report "needs login" |
| Token refresh | The SDK refreshes on 401 and writes the file | The same; the new tokens go back into the cookie with the response. If the refresh happens after a streamed answer has started, the stream hands the page a sealed copy, which the page posts to `/api/oauth/save` |
| Confirmation of destructive tools | The loop asks `Allow ...? [y/N]` and waits | The loop **pauses**: the request ends with the pending call(s), each with a server-signed approval; Approve/Decline sends the decision and the loop resumes (`continueTurn` in `agent/src/loop.ts`) |
| Time limits | None | `maxDuration = 60` on the chat route; per-request timeouts (Groq 20 s with one retry, each MCP HTTP request 15 s); no new LLM request starts in the last 25 s, and the page says to send "continue" |
| Who the user is | Whoever runs the terminal | Whoever knows the shared password (session cookie) |
| Slash commands (`/resources`, `/prompt`, ...) | Yes | No (out of scope) |

### One core, two hosts

The web app imports the agent's core straight from `../agent/src/*.ts`; nothing is copied. These files have no terminal or file-system code and are used by both: `loop.ts`, `mcp.ts`, `tools.ts`, `confirm.ts`, `llm.ts`, `oauth.ts` (the `OAuthClientProvider`), `login-store.ts` and `servers.ts`. How that builds:

- TypeScript: `allowImportingTsExtensions` in `tsconfig.json` (the agent's imports end in `.ts`, as Node's type stripping needs).
- Next.js: `turbopack.root` and `outputFileTracingRoot` are the repository root (`next.config.ts`), so Turbopack compiles files outside `web-agent/`.
- Dependencies: the agent's files import `@modelcontextprotocol/client` and `groq-sdk`, which Node resolves from `agent/node_modules`. So `npm install` / `npm ci` here also runs `npm ci` in `../agent` (`postinstall` in `package.json`). That also gives the tests the agent's in-process test servers.

What the agent refactor added for this: a `LoginStore` interface (the file store is one implementation, `MemoryLoginStore` another), the OAuth provider split from the terminal's browser login (`oauth-terminal.ts`), a provider mode that never starts a login (`interactive: false`), `LoginRequiredError`, `finishLogin` for a callback that arrives in another request, a resumable loop, request timeouts for `GroqLlm`, and the server list in `servers.ts`.

## Run it locally

Requires Node.js 22.18 or newer. The web agent runs on port **3001**; the blog stays on 3000.

1. Start the blog (terminal 1):

   ```bash
   cd blog
   npm install
   npm run dev          # http://localhost:3000
   ```

2. Configure the web agent:

   ```bash
   cd web-agent
   cp .env.example .env.local
   ```

   In `.env.local` set `WEB_AGENT_PASSWORD` (8+ characters), `SESSION_SECRET` (`openssl rand -base64 32`) and `GROQ_API_KEY`. Leave `NOTION_MCP_URL` empty if you do not use Notion.

3. Install and start (terminal 2):

   ```bash
   npm install          # also installs ../agent's dependencies
   npm run dev          # http://localhost:3001
   ```

   Or the production build: `npm run build && npm start`.

4. Open http://localhost:3001, log in with the password and try:

   - `List my posts`
   - `Write a short post titled "Hello from the web agent" tagged agent`
   - `Change the title of that post to "Hello again"` (asks first: Approve or Decline)
   - `Delete that post` (asks first)
   - with Notion connected: `Create a Notion page called Project Ideas with three ideas`, then `Turn that Notion page into a blog post`

**Show details** shows the full arguments sent with each `tools/call` and the full results; each answer shows the token usage Groq reported for that request. **New chat** forgets the conversation (it lives only in this browser tab).

Without `WEB_AGENT_PASSWORD` or `SESSION_SECRET` the page shows what is missing and every API route answers `503`; the app never runs open.

## Connecting Notion

Set `NOTION_MCP_URL=https://mcp.notion.com/mcp` and restart. The Connections panel shows Notion as **needs login**; click **Connect**:

1. The app connects to Notion, gets `401`, and the SDK finds Notion's authorization server (RFC 9728, RFC 8414) and registers this app as a client (Dynamic Client Registration) with the redirect URI **`<app origin>/api/oauth/callback`**, e.g. `http://localhost:3001/api/oauth/callback` locally or `https://YOUR-WEB-AGENT.vercel.app/api/oauth/callback` on Vercel.
2. The browser goes to Notion's authorization page. Checked locally: `https://mcp.notion.com/authorize?response_type=code&client_id=...&code_challenge=...&code_challenge_method=S256&redirect_uri=http://localhost:3001/api/oauth/callback&state=...&scope=default&resource=https://mcp.notion.com/mcp`.
3. You log in to Notion and allow access **(not verified)**.
4. Notion sends the browser to `/api/oauth/callback`; the app checks `state`, the SDK checks `iss` and exchanges the code, and the panel shows Notion as **connected** **(not verified)**.

Notion's tools then appear under `notion__...`. Notion offers many tools; `NOTION_TOOLS` keeps the request size down (Groq's free tier limits tokens per minute). **Disconnect** forgets the login in this browser (the tokens are not revoked at Notion; they expire there). If Notion ever requires a pre-registered client, set `NOTION_OAUTH_CLIENT_ID` (with the redirect URI above registered for it) **(not verified)**.

## With the OAuth-protected blog

With the blog's development authorization server (see "Protecting the MCP server with OAuth" in [`blog/README.md`](../blog/README.md)):

```bash
# terminal 1, in blog/
npm run auth:dev                        # http://127.0.0.1:9000 (DEV_AUTH_ACCESS_TOKEN_TTL=30 for short tokens)
# terminal 2, in blog/
MCP_AUTH_ISSUER=http://127.0.0.1:9000 npm run dev
# terminal 3, in web-agent/
npm run dev
```

The panel shows **blog: needs login**. **Connect** goes to the development server's "Allow access?" page; **Approve** brings you back to the chat with "Connected to "blog"", and the blog's tools work as before. Checked locally, including a refresh: with `DEV_AUTH_ACCESS_TOKEN_TTL=30`, after the token expired the next request got a `401`, the SDK used the refresh token, and the login cookie was rewritten.

With an identity provider without Dynamic Client Registration, create a client there with the redirect URI `<app origin>/api/oauth/callback` and set `BLOG_OAUTH_CLIENT_ID`. To try it with the development server: `DEV_AUTH_CLIENT_ID=web-agent DEV_AUTH_CLIENT_REDIRECT_URI=http://localhost:3001/api/oauth/callback npm run auth:dev` and `BLOG_OAUTH_CLIENT_ID=web-agent` here.

## Deploy to Vercel

Generic steps; the dashboard could not be checked, so names may differ **(may differ)**.

1. Deploy the blog first (see [`blog/README.md`](../blog/README.md)) and note its URL.
2. In Vercel, **Add New... > Project**, import this repository, and set **Root Directory** to `web-agent`. Framework: Next.js.
3. Keep **"Include files outside the root directory in the Build Step"** on (it is on by default) **(may differ)**: the app compiles `../agent/src` and its `postinstall` installs `../agent`'s dependencies.
4. Add the environment variables below, then deploy.
5. Set `WEB_AGENT_URL` to the deployment's URL (for example the production domain) and redeploy, so the OAuth redirect URI does not depend on request headers.
6. Open the app, log in, and **Connect** Notion (and the blog, if it requires a login).

| Variable | Required | Value |
|---|---|---|
| `WEB_AGENT_PASSWORD` | yes | The shared password (long) |
| `SESSION_SECRET` | yes | `openssl rand -base64 32`; changing it logs everyone out and forgets all MCP logins |
| `GROQ_API_KEY` | yes, for answers | Your Groq key |
| `GROQ_MODEL` | no | Default `openai/gpt-oss-20b` |
| `BLOG_MCP_URL` | yes on Vercel | `https://YOUR-BLOG.vercel.app/api/mcp` (the default `http://localhost:3000/api/mcp` does not exist there) |
| `BLOG_TOOLS` | no | Allow-list of blog tools |
| `BLOG_OAUTH_CLIENT_ID` | no | Pre-registered client for the blog's identity provider |
| `NOTION_MCP_URL` | no | `https://mcp.notion.com/mcp` to use Notion |
| `NOTION_TOOLS` | no | Allow-list of Notion tools |
| `NOTION_OAUTH_CLIENT_ID` | no | Pre-registered Notion client, if ever needed |
| `WEB_AGENT_URL` | recommended | `https://YOUR-WEB-AGENT.vercel.app` |

The chat route runs on the Node.js runtime with `export const maxDuration = 60` (`app/api/chat/route.ts`). 60 seconds fits the Hobby plan; on a plan with a higher limit raise it there; the loop's 25-second reserve follows automatically **(may differ: check your plan's limit)**.

## Security notes

- **One shared password.** Everyone who knows it is the same user: the same blog, the same Notion connection (per browser). There are no accounts. Use a long random password; the login limiter (5 wrong passwords per client per 15 minutes) lives in one function instance's memory only, so on Vercel it is a speed bump, not a guarantee.
- **Session cookie** `wa_session`: a JWT (HS256, 7 days) signed with a key derived from `SESSION_SECRET`; HttpOnly, SameSite=Lax, Secure in production. It holds only a random session id and the expiry. Logout deletes it and the MCP login cookies.
- **OAuth cookies** `wa_login_<server>` (client registration and access/refresh tokens, 30 days) and `wa_pending_<server>` (PKCE verifier, `state`, discovery results, 10 minutes): encrypted and authenticated (JWE), HttpOnly, SameSite=Lax, sent to `/api` only. The browser cannot read or change them. Anyone who copies them from the browser and has the password-protected session can use them with this app.
- **CSRF**: every POST route requires `Origin` to be the app's own origin and refuses `Sec-Fetch-Site` other than `same-origin`.
- **Approvals**: a destructive tool call runs only with the server's HMAC-signed approval for exactly that call id, tool name and argument string, in this session, within 15 minutes. A changed history, a token for another call or another session is refused before anything runs. The model's own calls are the only ones that get an approval token; a call written into the history by the browser does not.
- **The conversation comes from the browser.** A logged-in user can edit it (for example invent tool results); that only misleads the model in their own chat. The server's system message is always its own.
- **Headers**: a nonce-based Content-Security-Policy on the pages (`proxy.ts`; scripts and styles only from this app, `connect-src 'self'`, `frame-ancestors 'none'`), `default-src 'none'` on the API, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`.
- **Not protected**: the blog's REST API is open (as in milestone 8); the MCP login is per browser, not per person; tokens are not revoked on Disconnect.

## Limits

- 60 s per chat request (see above); long tasks stop with a message and continue when you send "continue". The step limit (8 LLM requests per turn) is the terminal agent's.
- Each request reconnects to every server (one `server/discover` or `initialize` plus `tools/list` each), which adds latency.
- The conversation is capped at 200 messages and 300,000 characters; then start a new chat.
- Cookies: at most 6 chunks of 3800 bytes per server; a larger login is refused with a message.
- Markdown is rendered without GitHub extensions (no tables); the model is asked to use lists.

## Develop

```bash
npm test           # Vitest: no network, no keys (scripted LLM, in-process MCP and OAuth servers)
npm run lint       # ESLint (eslint-config-next)
npm run typecheck  # next typegen && tsc --noEmit
npm run build
```

The tests reuse the terminal agent's test doubles (`../agent/tests/test-server.ts`, `oauth-server.ts`, `scripted-llm.ts`).

## Documentation used

- Next.js 16.5 docs shipped in `node_modules/next/dist/docs`: Turbopack `root`, route segment `maxDuration` and `runtime`, Proxy (`proxy.ts`), the Content Security Policy guide.
- MCP TypeScript SDK 2.4.0 type definitions and source (`OAuthClientProvider`, `auth()`, `StreamableHTTPClientTransport.finishAuth`).
- jose 6 (`SignJWT`, `jwtVerify`, `EncryptJWT`, `jwtDecrypt`) and groq-sdk 1.6 client options (`timeout`, `maxRetries`, `fetch`) from their type definitions.

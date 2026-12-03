# blog

The blog application and its MCP server. Built in milestones 1 to 3, with a resource and a prompt added in milestone 7 and optional OAuth protection of the MCP endpoint in milestone 8; the code is ready to deploy to Vercel (see [Deploy to Vercel](#deploy-to-vercel)).

One Next.js app with a web page and a REST API at `/api/posts`, both thin layers over one posts module (`lib/posts`). Posts are stored as a single JSON document behind a small storage interface (`lib/storage`): a local file in development, one private blob in Vercel Blob when deployed (see [Storage](#storage)). The same posts are also available to AI clients through an MCP endpoint at `/api/mcp` (see [MCP server](#mcp-server)), which Claude and ChatGPT can use once the app is deployed (see [Connect Claude](#connect-claude) and [Connect ChatGPT](#connect-chatgpt)).

## Run

Requires Node.js 22.12 or newer.

```bash
cd blog
npm install
npm run dev
```

Open http://localhost:3000. Posts are saved to `blog/data/posts.json` (ignored by Git); delete that file to start again.

## Test and check

```bash
npm test           # Vitest, runs once
npm run lint       # ESLint
npm run typecheck  # generates Next.js route types, then tsc --noEmit
npm run build      # production build
```

## Try the API

With `npm run dev` running:

```bash
# create a post (201)
curl -i -X POST http://localhost:3000/api/posts \
  -H 'Content-Type: application/json' \
  -d '{"title":"Hello MCP","content":"# First post\n\nWritten through the **REST API**.","tags":["mcp","intro"]}'

# list all posts, newest first
curl http://localhost:3000/api/posts

# search title, content and tags (case-insensitive)
curl 'http://localhost:3000/api/posts?q=mcp'

# get, update and delete one post (use an id from the responses above)
curl http://localhost:3000/api/posts/<id>
curl -X PATCH http://localhost:3000/api/posts/<id> \
  -H 'Content-Type: application/json' -d '{"tags":["mcp"]}'
curl -i -X DELETE http://localhost:3000/api/posts/<id>
```

| Method and path            | Success                | Errors                                |
| -------------------------- | ---------------------- | ------------------------------------- |
| `GET /api/posts`           | 200, all posts         |                                       |
| `GET /api/posts?q=term`    | 200, matching posts    |                                       |
| `POST /api/posts`          | 201, the created post  | 400 invalid input or JSON             |
| `GET /api/posts/:id`       | 200, the post          | 404                                   |
| `PATCH /api/posts/:id`     | 200, the updated post  | 400 invalid input or JSON, 404        |
| `DELETE /api/posts/:id`    | 204                    | 404                                   |

A post body takes `title` (required, 1 to 200 characters), `content` (required, Markdown) and `tags` (optional list of non-empty strings). A `PATCH` takes any of those fields. Errors come back as `{ "error": "..." }`.

Refresh http://localhost:3000 after creating a post to see it listed.

## MCP server

`/api/mcp` is a remote MCP server (Streamable HTTP, MCP spec revision 2026-07-28). It exposes the same posts as the REST API and the web page, through the same store, as six tools, one resource template and one prompt (see [Resources and prompts](#resources-and-prompts)). Tool definitions are in `lib/mcp/tools.ts`, the resource in `lib/mcp/resources.ts`, the prompt in `lib/mcp/prompts.ts`; the route in `app/api/mcp/route.ts` only wires them to the store.

| Tool           | Input                              | Returns                                                         | Hints                  |
| -------------- | ---------------------------------- | --------------------------------------------------------------- | ---------------------- |
| `list_posts`   | none                               | summaries (no `content`), newest first                          | read-only              |
| `search_posts` | `query`                            | summaries of matching posts, newest first                       | read-only              |
| `get_post`     | `id`                               | the full post, including `content`                              | read-only              |
| `create_post`  | `title`, `content`, `tags?`        | the full created post                                           | not destructive        |
| `update_post`  | `id`, `title?`, `content?`, `tags?` | the full updated post                                          | destructive, idempotent |
| `delete_post`  | `id`                               | `{ "deleted": true, "id": "..." }`                              | destructive, idempotent |

A summary is `id`, `title`, `tags`, `createdAt` and `updatedAt`; use `get_post` for the content. Results are JSON text. A missing post or invalid input comes back as a tool result with `isError: true` and a readable message, so the model can correct itself.

The server is stateless: there is no `initialize` handshake and no session. Every request is one `POST` that carries everything the server needs.

### Try it with the MCP Inspector

With `npm run dev` running, in a second terminal (the Inspector needs Node.js 22.23.4 or newer):

```bash
npx @modelcontextprotocol/inspector@2.17.0 --server-url http://localhost:3000/api/mcp --transport http
```

It prints a URL such as `http://127.0.0.1:6274?MCP_INSPECTOR_API_TOKEN=...` and tries to open it in your browser (open it yourself if it does not). The two flags preconfigure the server; if you start it with just `npx @modelcontextprotocol/inspector@2.17.0`, or the fields are empty, fill them in yourself:

- **Transport type:** Streamable HTTP
- **URL:** `http://localhost:3000/api/mcp`

Click **Connect**, open the **Tools** tab, then **List Tools**, pick a tool and run it.

The Inspector also has a command-line mode that prints the result and exits. `--protocol-era modern` makes it speak the 2026-07-28 revision (without it, it uses the older 2025 handshake, which this server also accepts):

```bash
npx @modelcontextprotocol/inspector@2.17.0 --cli http://localhost:3000/api/mcp --protocol-era modern --method tools/list
npx @modelcontextprotocol/inspector@2.17.0 --cli http://localhost:3000/api/mcp --protocol-era modern \
  --method tools/call --tool-name create_post --tool-arg title="Inspector post" content="Made by the Inspector CLI"
```

### Try it with curl

Each MCP message is a JSON-RPC request sent as its own `POST`. The headers:

- `Content-Type: application/json`: the body is one JSON-RPC message.
- `Accept: application/json, text/event-stream`: the client accepts a plain JSON reply or an event stream (the spec requires both).
- `MCP-Protocol-Version: 2026-07-28`: the protocol revision; must match `_meta` in the body.
- `Mcp-Method`: a copy of the JSON-RPC `method`, so proxies can route without reading the body.
- `Mcp-Name`: a copy of the tool name for `tools/call`, the prompt name for `prompts/get`, or the resource URI for `resources/read`; required for those three.

The body's `params._meta` must carry the protocol version and the client's capabilities (`{}` here). If a header and the body disagree, or `_meta` is missing, the server answers `400` with a JSON-RPC error.

List the tools:

```bash
curl -s http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/list' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```json
{"result":{"tools":[{"name":"list_posts","title":"List posts","description":"List every blog post, newest first. ...","inputSchema":{"type":"object","properties":{}},"annotations":{"readOnlyHint":true,"openWorldHint":false}}, ...five more...],"resultType":"complete","ttlMs":0,"cacheScope":"private","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"blog","version":"0.1.0"}}},"jsonrpc":"2.0","id":1}
```

Create a post:

```bash
curl -s http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' \
  -H 'Mcp-Name: create_post' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_post","arguments":{"title":"Hello from MCP","content":"Written through **MCP**.","tags":["mcp"]},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```json
{"result":{"content":[{"type":"text","text":"{\n  \"id\": \"ef5c8496-7088-431f-8e78-7f5a07169c6c\",\n  \"title\": \"Hello from MCP\",\n  \"content\": \"Written through **MCP**.\",\n  \"tags\": [\n    \"mcp\"\n  ],\n  \"createdAt\": \"2026-12-03T11:07:15.625Z\",\n  \"updatedAt\": \"2026-12-03T11:07:15.625Z\"\n}"}],"resultType":"complete","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"blog","version":"0.1.0"}}},"jsonrpc":"2.0","id":2}
```

The post is now in `GET /api/posts` and on http://localhost:3000. List the posts through MCP:

```bash
curl -s http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' \
  -H 'Mcp-Name: list_posts' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_posts","arguments":{},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```json
{"result":{"content":[{"type":"text","text":"[\n  {\n    \"id\": \"ef5c8496-7088-431f-8e78-7f5a07169c6c\",\n    \"title\": \"Hello from MCP\",\n    \"tags\": [\n      \"mcp\"\n    ],\n    \"createdAt\": \"2026-12-03T11:07:15.625Z\",\n    \"updatedAt\": \"2026-12-03T11:07:15.625Z\"\n  }\n]"}],"resultType":"complete","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"blog","version":"0.1.0"}}},"jsonrpc":"2.0","id":3}
```

The tool's own output is the JSON string inside `result.content[0].text`. Calling `get_post` with an unknown id returns `"isError":true` and the text `Post <id> not found` instead.

### Resources and prompts

Tools are only one of the three things an MCP server can offer. The other two are chosen by someone else:

| Primitive | Who decides to use it | In this server |
| --------- | --------------------- | -------------- |
| tool      | the model, in the middle of a conversation | `list_posts`, `create_post`, ... |
| resource  | the application (the host): it lists them, shows them in a picker and attaches the ones you pick as context | `blog://posts/{id}`: one post as Markdown |
| prompt    | the user: typically a slash command or menu entry | `draft_post`: asks the model to write a post and save it |

**The resource.** The URI template `blog://posts/{id}` stands for every post. `resources/templates/list` advertises the pattern, and `resources/list` names each existing post with its concrete URI (name and title = the post's title, description = date and tags). `resources/read` returns the post as `text/markdown`: the title as a heading, a line with tags and dates, then the content. An unknown id is a JSON-RPC error with code `-32602` (Invalid Params) and `data: { "uri": ... }`, the code the 2026-07-28 spec requires for a missing resource (earlier revisions used `-32002`). Unlike a tool, a resource has no `isError` result: the error is for the application, not the model.

**The prompt.** `draft_post` takes `topic` (required) and `tone` (optional) and returns one `user` message asking the model to draft a post on the topic and then save it with the `create_post` tool. The client sends that message to the model as if you had typed it. A missing `topic` is rejected with `-32602` before the prompt is built.

The `curl` requests follow [Try it with curl](#try-it-with-curl); only the method, `Mcp-Name` and `params` change. List the resources (with one post in the store):

```bash
curl -s http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: resources/list' \
  -d '{"jsonrpc":"2.0","id":4,"method":"resources/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```json
{"result":{"resources":[{"title":"Hello from MCP","description":"Blog post from 2026-12-03, tagged mcp","mimeType":"text/markdown","uri":"blog://posts/7b6ea24b-b543-49fe-adb7-f3c6f5747037","name":"Hello from MCP"}],"resultType":"complete","ttlMs":0,"cacheScope":"private","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"blog","version":"0.1.0"}}},"jsonrpc":"2.0","id":4}
```

`resources/templates/list` (same request, other method) returns the pattern: `{"name":"post","uriTemplate":"blog://posts/{id}","title":"Blog post",...}`.

Read one post (put a URI from the list in both `Mcp-Name` and `params.uri`):

```bash
curl -s http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: resources/read' \
  -H 'Mcp-Name: blog://posts/7b6ea24b-b543-49fe-adb7-f3c6f5747037' \
  -d '{"jsonrpc":"2.0","id":6,"method":"resources/read","params":{"uri":"blog://posts/7b6ea24b-b543-49fe-adb7-f3c6f5747037","_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```json
{"result":{"contents":[{"uri":"blog://posts/7b6ea24b-b543-49fe-adb7-f3c6f5747037","mimeType":"text/markdown","text":"# Hello from MCP\n\nTags: mcp | Created: 2026-12-03T17:39:14.432Z | Updated: 2026-12-03T17:39:14.432Z\n\nWritten through **MCP**."}],"resultType":"complete","ttlMs":0,"cacheScope":"private","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"blog","version":"0.1.0"}}},"jsonrpc":"2.0","id":6}
```

With an unknown id, for example `blog://posts/no-such-id`:

```json
{"jsonrpc":"2.0","id":7,"error":{"code":-32602,"message":"Post no-such-id not found","data":{"uri":"blog://posts/no-such-id"}}}
```

Get the prompt (`prompts/list` shows it and its two arguments):

```bash
curl -s http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: prompts/get' \
  -H 'Mcp-Name: draft_post' \
  -d '{"jsonrpc":"2.0","id":9,"method":"prompts/get","params":{"name":"draft_post","arguments":{"topic":"MCP resources","tone":"friendly"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```json
{"result":{"messages":[{"role":"user","content":{"type":"text","text":"Draft a blog post about: MCP resources\nWrite it in a friendly tone.\nGive it a short, specific title, write the content in Markdown (a few short paragraphs) and choose up to three tags.\nThen save it with the create_post tool, and reply with the new post's title and id."}}],"resultType":"complete","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"blog","version":"0.1.0"}}},"jsonrpc":"2.0","id":9}
```

Without `topic` (`"arguments":{}`):

```json
{"jsonrpc":"2.0","id":10,"error":{"code":-32602,"message":"Invalid arguments for prompt draft_post: topic: Invalid input: expected string, received undefined"}}
```

The server only returns the message; it does not run a model. Sending it to a model is the client's job, as the agent's `/prompt` command does (see [`agent/README.md`](../agent/README.md)).

### Browser requests and the Origin check

Browsers add an `Origin` header (the site of the page that sent the request) to requests a web page makes to another site. The MCP spec requires a server to check it and answer `403` when it is present and not allowed, so that a web page you happen to visit cannot use your browser to call the server. `lib/mcp/origin.ts` does this before any MCP message is handled:

- no `Origin` header (curl, the Inspector CLI, Claude's and ChatGPT's servers): served as usual;
- `Origin` is the server's own site (for example `http://localhost:3000` locally, or your `*.vercel.app` address when deployed): served;
- `Origin` is listed in the `MCP_ALLOWED_ORIGINS` environment variable (comma-separated, for example `https://example.com,https://other.example`): served;
- any other `Origin`: `403` with `{"jsonrpc":"2.0","error":{"code":-32000,"message":"Invalid Origin: <host>"},"id":null}`, and no tool runs.

The comparison uses the MCP SDK's own helper, which compares hostnames only (scheme and port are ignored). This is **not** authentication: anyone who knows the URL can still call every tool from outside a browser, unless the endpoint is protected with OAuth (see [Protecting the MCP server with OAuth](#protecting-the-mcp-server-with-oauth)).

Try it with `npm run dev` running (the list-tools request from above, plus an `Origin` header):

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/mcp \
  -H 'Origin: https://evil.example' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/list' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
# 403; with -H 'Origin: http://localhost:3000' instead it prints 200
```

## Protecting the MCP server with OAuth

Off by default. With `MCP_AUTH_ISSUER` unset, `/api/mcp` is open exactly as in the earlier milestones (and a production server logs one warning line saying so). With it set, every MCP request needs an OAuth access token, as the [MCP authorization spec](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/index.mdx) (revision 2026-07-28) describes.

**Only the MCP endpoint is protected.** The REST API (`/api/posts`) and the web page are unchanged: anyone who knows the URL can still create, change and delete posts through REST. Protecting REST writes as well (with the same tokens, or by turning REST writes off) is a decision waiting for the owner.

### Three roles

| Role | Who | What it does |
| --- | --- | --- |
| **Client** | Claude, ChatGPT, our agent | Finds out who issues tokens, sends the person to log in, gets a token, sends it with every MCP request |
| **Resource server** | this blog (`/api/mcp`) | Only **checks** tokens. It never sees a password and never issues a token |
| **Authorization server** | an identity provider (or `npm run auth:dev` locally) | Logs the person in, asks for consent, issues tokens signed with its private key |

The blog trusts the authorization server named in `MCP_AUTH_ISSUER` and nothing else. It checks a token on its own with that server's public keys, so no call to the identity provider is needed per request.

### What happens on the wire

1. The client sends an MCP request without a token. The blog answers:

   ```
   HTTP/1.1 401 Unauthorized
   www-authenticate: Bearer error="invalid_token", error_description="No authorization provided", resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"
   ```

2. The client reads that **protected resource metadata** (RFC 9728). It names the authorization server:

   ```json
   {"resource":"http://localhost:3000/api/mcp","authorization_servers":["http://127.0.0.1:9000"],"bearer_methods_supported":["header"],"resource_name":"mcp-playground blog"}
   ```

3. The client reads the authorization server's own metadata (RFC 8414, `/.well-known/oauth-authorization-server`): where to log in, where to get tokens, where to register.
4. The client gets a `client_id` (Dynamic Client Registration, a Client ID Metadata Document, or one created by hand), then sends the person's browser to the authorization server with PKCE (S256), a `state`, and `resource=http://localhost:3000/api/mcp` (RFC 8707: "the token is for this server").
5. The person logs in and approves. The browser comes back to the client with a `code`; the client trades it, plus its PKCE verifier and the same `resource`, for an access token (a JWT) and a refresh token.
6. The client retries the MCP request with `Authorization: Bearer <token>`. The blog checks the token (below) and serves the request. When the token expires the blog answers 401 again and the client uses the refresh token.

What the blog checks (`lib/mcp/token-verifier.ts`, with [jose](https://github.com/panva/jose)):

- the **signature**, with one of the authorization server's public keys (its JWKS), using an asymmetric algorithm (RS*, PS*, ES*, EdDSA). Unsigned tokens (`alg: none`) and shared-secret tokens (HS256/384/512) are always refused;
- **`iss`** is exactly `MCP_AUTH_ISSUER`;
- **`aud`** is this server (`MCP_AUTH_AUDIENCE`, default the server's own `/api/mcp` URL). This is the check that matters most for MCP: a token the same identity provider issued for another server or API is refused, so a token cannot be replayed from one service to another;
- **`exp`** is present and in the future, **`nbf`** (if present) is not in the future (30 seconds of clock leeway);
- the **scopes** in `MCP_AUTH_REQUIRED_SCOPES`, read from `scope` (space-separated string) or `scp` (array), when that variable is set.

Answers:

| Situation | Status | `WWW-Authenticate` |
| --- | --- | --- |
| no token, not a JWT, bad signature, wrong `iss` or `aud`, expired | `401` | `Bearer error="invalid_token", error_description="...", resource_metadata="..."` (+ `scope="..."` when scopes are required) |
| valid token without a required scope | `403` | `Bearer error="insufficient_scope", ..., scope="...", resource_metadata="..."` |
| the signing keys cannot be fetched | `500` | none (`server_error`: the token could not be checked; a 401 would send the client into a pointless new login) |
| `MCP_AUTH_*` set but invalid (for example `http://` for a non-local issuer) | `500` | none; logged once. The endpoint stays closed rather than open |

The Origin check runs first, then the token check. The verified token reaches the tools as `ctx.http.authInfo` (`clientId`, `scopes`, `extra.subject`); no tool uses it yet. Tokens are never logged.

Signing keys are downloaded once and cached for up to 10 minutes. A token signed with a key id (`kid`) the cache does not know triggers one new download (at most once every 30 seconds), which is how a key rotation at the identity provider is picked up. These downloads bypass Next.js's own `fetch` cache (`cache: "no-store"`), which would otherwise keep serving the old keys.

Not covered in this milestone:

- **Opaque (non-JWT) access tokens.** Some providers issue random strings that only they can check (token introspection, RFC 7662). The blog accepts JWT access tokens only; the provider must issue JWTs for this API.
- **Different scopes for read and write tools.** One set of required scopes applies to the whole endpoint. The SDK can challenge per tool (`scopeChallenge: requireScopes("...")` on a tool's registration); this was left out to keep the milestone small.
- **The authorization server metadata mirrored at the blog's own origin** (for clients of the 2025-03-26 spec that look for `/.well-known/oauth-authorization-server` on the MCP server itself). Current clients follow `authorization_servers`.
- **DPoP** (sender-constrained tokens).

### Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_AUTH_ISSUER` | unset: auth off | The authorization server's issuer URL, exactly as in its metadata and in `iss` (a trailing slash counts). `https://`, or `http://` on `localhost`/`127.0.0.1` only |
| `MCP_AUTH_AUDIENCE` | the public URL of `/api/mcp`, from the request | The `aud` tokens must carry, and the `resource` in the metadata. **Set it in production** (for example `https://<your-project>.vercel.app/api/mcp`): the default is built from the request's `Host` / `X-Forwarded-Host` header |
| `MCP_AUTH_JWKS_URL` | `jwks_uri` from the issuer's metadata | Where the public signing keys are. Discovery tries `/.well-known/oauth-authorization-server` and then `/.well-known/openid-configuration`, with the RFC 8414 path rules for issuers that have a path |
| `MCP_AUTH_REQUIRED_SCOPES` | none | Scopes every token must have, space or comma separated. Also listed as `scopes_supported` in the metadata and in the `scope=` of every challenge |

The protected resource metadata is served at `/.well-known/oauth-protected-resource/api/mcp` (the URL in the 401) and at `/.well-known/oauth-protected-resource` (the fallback clients try when a 401 does not name one), both with CORS for browser-based clients. Both answer 404 while auth is off.

### Try it locally with the development authorization server

`dev/auth-server.mts` is a small OAuth 2.1 authorization server for trying the whole flow on one computer, without an identity provider account. **Development only, never deploy it:** there are no passwords (whoever clicks "Approve" is the fixed user `demo-user`), everything is in memory, it listens on 127.0.0.1 only and refuses to start when `VERCEL` or `NODE_ENV=production` is set. It offers metadata, a JWKS, Dynamic Client Registration, `/authorize` with PKCE S256 required and an approval page, and `/token` for `authorization_code` and `refresh_token` (refresh tokens rotate). The access token's `aud` is the `resource` the client asked for.

Three terminals, from the repository root. Node.js 22.18 or newer (the server is TypeScript run directly by Node).

**1. The authorization server** (`DEV_AUTH_ACCESS_TOKEN_TTL=30` makes tokens expire after 30 seconds so you can see a refresh; the default is 300):

```bash
cd blog
DEV_AUTH_ACCESS_TOKEN_TTL=30 npm run auth:dev
```

```
=====================================================================
  DEVELOPMENT-ONLY OAUTH AUTHORIZATION SERVER. NEVER DEPLOY THIS.
  Anyone who opens its approval page logs in as "demo-user".
  No passwords, in-memory state, a new signing key on every start.
=====================================================================
Issuer:             http://127.0.0.1:9000
Metadata:           http://127.0.0.1:9000/.well-known/oauth-authorization-server
Access tokens last: 30 s (DEV_AUTH_ACCESS_TOKEN_TTL)
Start the blog with MCP_AUTH_ISSUER=http://127.0.0.1:9000. Stop this server with Ctrl+C.
```

Other settings: `DEV_AUTH_PORT` (default 9000), `DEV_AUTH_CLIENT_ID` (a pre-registered public client, see below) and `DEV_AUTH_CLIENT_REDIRECT_URI` (its redirect URI, default `http://127.0.0.1:8765/callback`).

**2. The blog, protected** (`npm run dev` works too):

```bash
cd blog
npm run build
MCP_AUTH_ISSUER=http://127.0.0.1:9000 npx next start -p 3000
```

Without a token, and with a token that is not one:

```bash
curl -i http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/list' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```
HTTP/1.1 401 Unauthorized
content-type: application/json
www-authenticate: Bearer error="invalid_token", error_description="No authorization provided", resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"

{"error":"invalid_token","error_description":"No authorization provided"}
```

The same with `-H 'Authorization: Bearer garbage'` added:

```
HTTP/1.1 401 Unauthorized
www-authenticate: Bearer error="invalid_token", error_description="The access token is not a signed JWT", resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"
```

The metadata document:

```bash
curl -i http://localhost:3000/.well-known/oauth-protected-resource/api/mcp
```

```
HTTP/1.1 200 OK
access-control-allow-origin: *
cache-control: max-age=3600
content-type: application/json

{"resource":"http://localhost:3000/api/mcp","authorization_servers":["http://127.0.0.1:9000"],"bearer_methods_supported":["header"],"resource_name":"mcp-playground blog"}
```

**3. The agent.** Nothing to configure: the agent logs in to the blog when the blog answers 401, the same way as for Notion.

```bash
cd agent
npm start -- --yes "Create a blog post titled 'OAuth works' with the content 'Created through the protected MCP endpoint.' and tags oauth, mcp. Then tell me its id."
```

```
"blog" needs you to log in. Open this URL in your browser and allow access:

  http://127.0.0.1:9000/authorize?response_type=code&client_id=dev-...&code_challenge=...&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Fcallback&state=...&resource=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fmcp

Waiting up to 300 s for the browser to come back to http://127.0.0.1:8765/callback ...
```

The browser shows "Allow access? mcp-playground agent wants to use http://localhost:3000/api/mcp as demo-user." with the client ID, where the browser goes next (`127.0.0.1:8765`) and the scope. Click **Approve**; the tab says "Logged in" and the agent continues:

```
Logged in to "blog".
Model: openai/gpt-oss-20b (Groq)
Connected MCP servers:
  blog  http://localhost:3000/api/mcp  (MCP 2026-07-28, server blog 0.1.0, logged in with OAuth)
...
  -> blog__create_post {"content":"Created through the protected MCP endpoint.","tags":["oauth","mcp"],"title":"OAuth works"}
  <- blog__create_post: { "id": "bc0942cc-...", "title": "OAuth works", ...
agent> The post was created successfully.
```

Start the agent again within 30 seconds: no browser, the stored token is used. Start it after 30 seconds: still no browser; with `--verbose` you see the refresh:

```
--- HTTP POST http://localhost:3000/api/mcp ---
authorization: Bearer [redacted]
=> 401
www-authenticate: Bearer error="invalid_token", error_description="Token has expired", resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"
...
--- HTTP POST http://127.0.0.1:9000/token ---
grant_type=refresh_token&refresh_token=[redacted]&resource=http://localhost:3000/api/mcp&client_id=dev-...
=> 200
--- HTTP POST http://localhost:3000/api/mcp ---
authorization: Bearer [redacted]
=> 200
```

The login is stored in `agent/.tokens/blog.json` (mode 0600). The development server forgets everything when it stops, including its signing key and the registered clients. After restarting it, restart the blog too (it keeps the old public key cached for up to 10 minutes and fetches new keys at most every 30 seconds) and run `npm start -- --logout` in `agent/` to forget the old login.

To try a client_id created by hand instead of Dynamic Client Registration, start the authorization server with `DEV_AUTH_CLIENT_ID=blog-agent` and the agent with `BLOG_OAUTH_CLIENT_ID=blog-agent`.

Stop all three with Ctrl+C. The blog without `MCP_AUTH_ISSUER` is open again (and the metadata URLs answer 404).

### Choosing an identity provider

No identity provider account exists for this project yet, so nothing below has been tried with a real provider. The code is provider-agnostic: it needs an issuer URL, and optionally an audience and a JWKS URL.

What a provider **must** support to protect this server:

1. **JWT access tokens** signed with an asymmetric key and a public **JWKS**, published through RFC 8414 or OpenID Connect discovery metadata (or a JWKS URL you can put in `MCP_AUTH_JWKS_URL`). Some providers issue opaque tokens by default or for some APIs; those will not work here.
2. **An audience equal to this server's URL**, ideally set from the **`resource` parameter** (RFC 8707) that MCP clients send. Some providers instead have you register an "API" with a fixed audience identifier; that works only if the identifier is exactly `https://<your-project>.vercel.app/api/mcp`.
3. **A way for clients to get a client_id without your help**: **Client ID Metadata Documents** (preferred by the 2026-07-28 spec, advertised as `client_id_metadata_document_supported: true`) or **Dynamic Client Registration** (RFC 7591, `registration_endpoint`). Without either, each client needs a client_id you create by hand: our agent supports that (`BLOG_OAUTH_CLIENT_ID`); whether Claude and ChatGPT let you enter one is not verified.
4. **Authorization code flow with PKCE S256** for public clients (no client secret), and `code_challenge_methods_supported` in its metadata (MCP clients refuse a server without it).
5. **Redirect URIs** for the clients: `http://127.0.0.1:8765/callback` for our agent (a loopback redirect; the provider must allow `http` on 127.0.0.1) and the callback URLs Claude and ChatGPT use (not verified: Claude's has been reported as `https://claude.ai/api/mcp/auth_callback`; check each product's documentation).
6. Recommended: **refresh tokens** (rotating), the **`iss` parameter** on the authorization response (RFC 9207), short-lived access tokens.

Candidates that are often mentioned for MCP servers (listed as options only; their support for each point above is **not verified**): Auth0, Okta, Microsoft Entra ID, Keycloak (self-hosted), WorkOS AuthKit, Stytch, Descope, Clerk. Check each against the list, in the provider's current documentation, before choosing.

Generic setup (placeholders, adapt to the provider's own words):

1. Create a tenant / application at the provider. Note its **issuer URL**, for example `https://YOUR-TENANT.example-idp.com/` (placeholder), and check that `https://YOUR-TENANT.example-idp.com/.well-known/oauth-authorization-server` or `/.well-known/openid-configuration` answers with that exact `issuer` and a `jwks_uri`.
2. Register this server as an API / resource with identifier `https://<your-project>.vercel.app/api/mcp`, JWT access tokens, an asymmetric signing algorithm (RS256 or ES256).
3. Turn on Dynamic Client Registration or Client ID Metadata Documents for that API, or create a public client (no secret, PKCE required) with the redirect URIs from point 5 above.
4. Optional: define a scope such as `blog:mcp` and require it with `MCP_AUTH_REQUIRED_SCOPES=blog:mcp`.
5. In Vercel, **Settings > Environment Variables** *(may differ)*: set `MCP_AUTH_ISSUER` and `MCP_AUTH_AUDIENCE=https://<your-project>.vercel.app/api/mcp` (and the others if needed), then redeploy.
6. Check with curl: `/api/mcp` without a token answers 401 with the `resource_metadata` header, and the metadata URL lists your issuer.
7. In Claude, remove the connector added with **No sign-in** and add it again: the dialog should now detect OAuth (not verified). Connect our agent with `BLOG_MCP_URL=https://<your-project>.vercel.app/api/mcp`.

## Storage

`lib/storage/index.ts` picks the store from the environment when the app starts handling requests:

| Environment                                         | Store                                                                                     |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID` is set   | `BlobStore`: all posts in one private blob, `posts.json`, in Vercel Blob                  |
| neither is set, `VERCEL` is set (deployed, no store) | reads return no posts; writes fail with "No Vercel Blob store is connected to this project ..." |
| neither is set (local development)                  | `FileStore`: `data/posts.json`, as before                                                 |

Vercel's servers have a read-only filesystem, so a deployment needs Blob. `BlobStore` reads the blob from origin storage on every request (`useCache: false`), so a post created a moment ago is always visible. Writes replace the whole blob, last write wins: two changes at the same instant can overwrite each other. That is acceptable for this project; a production app would use a database or conditional writes.

`.env.example` lists the optional variables. Locally you do not need any of them.

## Deploy to Vercel

The code is ready to deploy; these steps are done in the Vercel dashboard by you. Vercel's documentation could not be read while writing this guide, so button names and menu places marked *(may differ)* are from memory and may not match what you see. If a step looks different, follow the dashboard and note what changed.

1. **Import the repository.** Sign in to Vercel with GitHub, choose **Add New... > Project** *(may differ)* and import this GitHub repository.
2. **Set the Root Directory to `blog`.** The repository holds two apps, so in the import screen set **Root Directory** to `blog` *(may differ: it may be under an "Edit" button next to the directory)*. Vercel should then detect Next.js. Leave the build and install commands at their defaults and add no environment variables.
3. **Deploy.** The first deployment works but cannot save posts yet: the site shows "No posts yet", and creating a post answers `500` with "No Vercel Blob store is connected to this project ...".
4. **Create a Blob store.** In the project, open the **Storage** tab, create a **Blob** store and choose **private** access *(may differ)*.
5. **Connect it to the project** for the Production environment (and Preview if you like) *(may differ: Vercel may connect it for you when you create it from the project)*. A search-result summary of Vercel's docs says that connecting a store adds `BLOB_STORE_ID` to the project and that the SDK then authenticates with Vercel's OIDC token; a `BLOB_READ_WRITE_TOKEN` is only added if you tick that option. The app works with either. Check **Settings > Environment Variables** *(may differ)*: you should see `BLOB_STORE_ID` and/or `BLOB_READ_WRITE_TOKEN`.
6. **Redeploy.** Environment variables only reach new deployments: open **Deployments**, pick the latest one and choose **Redeploy** *(may differ)*.
7. **Check it works.** Your production address is shown on the project page, for example `https://<your-project>.vercel.app`. Open it in a browser, then from a terminal:

   ```bash
   # create a post through the REST API (201)
   curl -i -X POST https://<your-project>.vercel.app/api/posts \
     -H 'Content-Type: application/json' \
     -d '{"title":"Hello from Vercel","content":"Stored in **Vercel Blob**.","tags":["deploy"]}'

   # list the tools through MCP (200 with six tools)
   curl -s https://<your-project>.vercel.app/api/mcp \
     -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -H 'MCP-Protocol-Version: 2026-07-28' \
     -H 'Mcp-Method: tools/list' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
   ```

   Refresh the site: the new post is listed. If the create call answers `500` with the "No Vercel Blob store is connected" message, step 5 or 6 did not take effect. Any other `500`: open the deployment's **Logs** *(may differ)* and look for the error.

Use the **production** address (`https://<your-project>.vercel.app`) for Claude and ChatGPT. Vercel can put Deployment Protection (a Vercel login) in front of preview deployments and their per-deployment URLs; Claude's and ChatGPT's servers cannot log in to Vercel, so a protected URL would not work for them. This could not be confirmed from Vercel's documentation: if the production URL asks for a Vercel login in a private browser window, look at **Settings > Deployment Protection** *(may differ)*.

**Anyone with the URL can change your posts.** Without `MCP_AUTH_ISSUER` there is no sign-in: anyone who finds the address can create, edit and delete posts through the REST API or MCP. With it, MCP needs a login (see [Protecting the MCP server with OAuth](#protecting-the-mcp-server-with-oauth)), but the REST API stays open. Keep the URL to yourself and do not put anything in posts you would mind losing. To take the app offline, Vercel may offer a way to pause the project in its settings *(may differ)*; otherwise delete the project (and the Blob store) and import it again later.

## Connect Claude

Claude connects to the server from Anthropic's servers over the internet, so this needs the deployed production URL, not `localhost`. Steps from Claude's help page [Add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/add-unlisted) (custom connectors work on the Free, Pro, Max, Ultra, Team and Enterprise plans; on Free you can add one; on Team and Enterprise an Owner adds it for the organization):

1. Go to [Connectors](https://claude.ai/customize/connectors), select **Add**, then **Add custom connector**.
2. Enter a name (for example `My blog`) and the server URL `https://<your-project>.vercel.app/api/mcp`, then click **Continue**.
3. For **Authentication**, choose **No sign-in** (the dialog may already show it as **Detected**). Leave **Advanced > Transport** as it is. With `MCP_AUTH_ISSUER` set, the server asks for OAuth instead; see [Choosing an identity provider](#choosing-an-identity-provider) (not verified with Claude).
4. Click **Add**.
5. In a new chat, click **+** and check the connector is turned on for that chat.

Then try, one at a time:

- `List my blog posts.`
- `Create a post titled "Notes on MCP" about what the Model Context Protocol is, tagged mcp.`
- `Change the title of the post "Notes on MCP" to "What MCP is".`
- `Delete the post "What MCP is".`

What to look for:

- Claude calls `list_posts`, `create_post`, `update_post` and `delete_post`, and shows the tool calls in the chat.
- Claude asks for your permission before it runs a tool (the help page advises clicking **Always allow** only for servers you trust). You can also set each tool to **Blocked** on the connector's page.
- After a create, refresh `https://<your-project>.vercel.app`: the post is there. After the delete, it is gone.

Report back: whether the connector was added with **No sign-in**, whether each prompt worked, what the permission prompts looked like, and any error message.

## Connect ChatGPT

ChatGPT can use remote MCP servers through **developer mode**. OpenAI's developer-mode guide could not be read while writing this; what is below comes from search-result summaries of OpenAI's help center, so treat all of it as unconfirmed:

- OpenAI's help center describes developer mode and full MCP connectors as available for ChatGPT Business and Enterprise/Edu on the web. Earlier it was a beta for Plus and Pro, and an OpenAI forum post says the explicit developer-mode switch was later removed. **It may not be available on your plan.**
- For individual accounts the setting is described as **Settings > Apps > Advanced settings** *(may differ)*; there you would turn on developer mode and add an app/connector with the URL `https://<your-project>.vercel.app/api/mcp` and no authentication *(may differ)*.

If you can add it, try the same prompts as for Claude and check that ChatGPT asks to confirm the write actions. Report back: your ChatGPT plan, whether you found developer mode or a way to add a custom MCP server (and the exact menu path), whether "no authentication" was offered, and what happened with each prompt.

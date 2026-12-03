# blog

The blog application and its MCP server. Built in milestones 1 to 3; the code is ready to deploy to Vercel (see [Deploy to Vercel](#deploy-to-vercel)).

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

`/api/mcp` is a remote MCP server (Streamable HTTP, MCP spec revision 2026-07-28). It exposes the same posts as the REST API and the web page, through the same store, as six tools. Tool definitions are in `lib/mcp/tools.ts`; the route in `app/api/mcp/route.ts` only wires them to the store.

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
- `Mcp-Name`: a copy of the tool name, required for `tools/call`.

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

### Browser requests and the Origin check

Browsers add an `Origin` header (the site of the page that sent the request) to requests a web page makes to another site. The MCP spec requires a server to check it and answer `403` when it is present and not allowed, so that a web page you happen to visit cannot use your browser to call the server. `lib/mcp/origin.ts` does this before any MCP message is handled:

- no `Origin` header (curl, the Inspector CLI, Claude's and ChatGPT's servers): served as usual;
- `Origin` is the server's own site (for example `http://localhost:3000` locally, or your `*.vercel.app` address when deployed): served;
- `Origin` is listed in the `MCP_ALLOWED_ORIGINS` environment variable (comma-separated, for example `https://example.com,https://other.example`): served;
- any other `Origin`: `403` with `{"jsonrpc":"2.0","error":{"code":-32000,"message":"Invalid Origin: <host>"},"id":null}`, and no tool runs.

The comparison uses the MCP SDK's own helper, which compares hostnames only (scheme and port are ignored). This is **not** authentication: anyone who knows the URL can still call every tool from outside a browser. Sign-in (OAuth) is a later milestone.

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

## Storage

`lib/storage/index.ts` picks the store from the environment when the app starts handling requests:

| Environment                                         | Store                                                                                     |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID` is set   | `BlobStore`: all posts in one private blob, `posts.json`, in Vercel Blob                  |
| neither is set, `VERCEL` is set (deployed, no store) | reads return no posts; writes fail with "No Vercel Blob store is connected to this project ..." |
| neither is set (local development)                  | `FileStore`: `data/posts.json`, as before                                                 |

Vercel's servers have a read-only filesystem, so a deployment needs Blob. `BlobStore` reads the blob from origin storage on every request (`useCache: false`), so a post created a moment ago is always visible. Writes replace the whole blob, last write wins: two changes at the same instant can overwrite each other. That is acceptable for this project; a production app would use a database or conditional writes.

`.env.example` lists the optional variables. Locally you do not need any of them.


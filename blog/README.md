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

**Anyone with the URL can change your posts.** There is no sign-in yet: anyone who finds the address can create, edit and delete posts through the REST API or MCP. Keep the URL to yourself and do not put anything in posts you would mind losing. To take the app offline, Vercel may offer a way to pause the project in its settings *(may differ)*; otherwise delete the project (and the Blob store) and import it again later.

## Connect Claude

Claude connects to the server from Anthropic's servers over the internet, so this needs the deployed production URL, not `localhost`. Steps from Claude's help page [Add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/add-unlisted) (custom connectors work on the Free, Pro, Max, Ultra, Team and Enterprise plans; on Free you can add one; on Team and Enterprise an Owner adds it for the organization):

1. Go to [Connectors](https://claude.ai/customize/connectors), select **Add**, then **Add custom connector**.
2. Enter a name (for example `My blog`) and the server URL `https://<your-project>.vercel.app/api/mcp`, then click **Continue**.
3. For **Authentication**, choose **No sign-in** (the dialog may already show it as **Detected**). Leave **Advanced > Transport** as it is.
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

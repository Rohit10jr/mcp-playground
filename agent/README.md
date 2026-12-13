# agent

A terminal AI agent that manages the blog's posts by talking to the blog's MCP server. GroqCloud provides the LLM; the official MCP TypeScript SDK (v2) provides the MCP client. The agent loop is written by hand, with no agent framework, so every step is visible in `src/`.

> Built in milestone 4 and tested **without a real Groq key**: the tests and the end-to-end check replace Groq with a scripted stand-in. The MCP side was checked end to end against the running blog. The first real conversation with Groq happens on your machine with your key.

## What it is in MCP terms

- **Host**: this program. It owns the conversation, the LLM and the user, and decides what to run.
- **Client**: inside the host, one MCP client per server (`src/mcp.ts`). It connects over Streamable HTTP, lists the server's tools and sends `tools/call`.
- **Server**: the blog's `/api/mcp` endpoint, which offers six tools (`list_posts`, `search_posts`, `get_post`, `create_post`, `update_post`, `delete_post`).

**The LLM never speaks MCP.** The host translates the MCP tools into Groq's function-tool format (`src/tools.ts`); the model answers with a request to call a function by name; the host routes that call to the MCP server that owns the tool, then hands the result back to the model as a `tool` message.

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
 |        |                                 - MCP tools/call --+--> blog MCP server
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

In the chat, `/tools` lists the tools again and `/exit`, Ctrl+D or Ctrl+C quits.

## Configuration

| Variable        | Default                         | Meaning                                       |
| --------------- | ------------------------------- | --------------------------------------------- |
| `GROQ_API_KEY`  | none (required)                 | Your Groq API key                             |
| `GROQ_MODEL`    | `openai/gpt-oss-20b`            | Groq model; it must support tool use          |
| `BLOG_MCP_URL`  | `http://localhost:3000/api/mcp` | The blog's MCP endpoint                       |
| `AGENT_VERBOSE` | unset                           | `1` is the same as `--verbose`                |

The MCP servers are a list in `src/config.ts` with one entry, `blog`; a second server is one more entry. Tool names must be unique across all servers, and the agent refuses to start if two servers offer the same name.

## Example prompts

- `list my posts`
- `find posts about mcp and show me the newest one`
- `write a short post titled "Hello from the agent" tagged agent`
- `add the tag "draft" to my post about MCP`
- `delete the post titled "Hello from the agent"`

## What the printed lines mean

At start the agent prints the model, each connected server with the MCP protocol revision it negotiated, and each tool with whether it asks for confirmation:

```
Model: openai/gpt-oss-20b (Groq)
Connected MCP servers:
  blog  http://localhost:3000/api/mcp  (MCP 2026-07-28, server blog 0.1.0)
Tools:
  list_posts    blog  runs without asking
  ...
  delete_post   blog  asks for confirmation
```

While it works, every tool call the model asks for is shown:

| Line                                         | Meaning                                                         |
| -------------------------------------------- | --------------------------------------------------------------- |
| `  -> blog.get_post {"id":"..."}`            | the host sends `tools/call` to the `blog` server with these arguments |
| `  <- blog.get_post: {...}`                  | the tool's result text (one line, cut at 200 characters), which goes back to the model |
| `  <- blog.get_post (tool error): ...`       | the tool ran but reported a failure (`isError: true`); the model sees it and can recover |
| `  -- blog.delete_post declined, not called` | you answered no; the model is told you declined                 |
| `  !! blog.list_posts failed: ...`           | the call itself failed (bad JSON arguments, unknown tool, server down); the model is told |
| `agent> ...`                                 | the model's final answer                                        |

With `--verbose` (or `AGENT_VERBOSE=1`) the agent also prints, as JSON, each request sent to the LLM (the whole message list and the tool definitions), each reply from the LLM (including its `tool_calls`), each MCP `tools/call` and each full result.

## The confirmation rule

Before calling a tool, the agent reads the tool's MCP annotations:

- `readOnlyHint: true`: runs without asking.
- otherwise, `destructiveHint: false`: runs without asking (the tool only adds, like `create_post`).
- otherwise (`destructiveHint: true`, or missing, since the spec's default is `true`): asks `Allow blog.delete_post {"id":"..."}? [y/N]`. Only `y` or `yes` approves.

In one-shot mode the question is asked on the terminal; if stdin is not a terminal (a script or a pipe), it is declined unless you pass `--yes`, which approves every confirmation. A declined call is never sent; the model gets a message saying the user declined.

## Troubleshooting

- **`Could not connect to the MCP server "blog" ...`**: the blog is not running or `BLOG_MCP_URL` is wrong. Start it with `npm run dev` in `blog/`.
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

The tests use no network and no key: the MCP server runs in-process through the SDK's `createMcpHandler`, and the transport's `fetch` calls it directly.

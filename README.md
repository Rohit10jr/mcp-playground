# mcp-playground

A learning project that covers both sides of MCP (Model Context Protocol).

- **`blog/`** — a small blog app (web page, REST API, JSON storage) that exposes its create, read, update and delete operations through its own remote MCP server, so Claude, ChatGPT and other MCP clients can manage posts.
- **`agent/`** — a terminal AI agent (GroqCloud as the LLM) that acts as an MCP host: it connects to the Notion MCP server and to the blog MCP server, discovers their tools and calls them.

## Status

Milestones 1 to 3 are built: the blog core, its REST API, a read-only web page and an MCP server at `/api/mcp` with six tools for managing posts (`blog/`). The blog code is ready to deploy to Vercel, with posts stored in Vercel Blob, but it is not deployed yet; [`blog/README.md`](blog/README.md) has the deployment steps and how to connect Claude and ChatGPT. Milestone 4 built the agent (`agent/`): a terminal chat that uses Groq as the LLM, connects to the blog's MCP server as an MCP client, runs the tool-calling loop itself and asks before destructive tools; see [`agent/README.md`](agent/README.md). Milestone 5 lets the agent use several MCP servers at once (tool names prefixed with their server, per-server tool allow-lists) and adds Notion's hosted MCP server with an OAuth browser login; that login has been checked against the real Notion server up to the browser step only, since no Notion account was available during the build. Milestone 6 is an experiment, `npm run compare` in `agent/`: it runs one prompt through the agent's own loop and through Groq's built-in remote MCP support, where Groq's servers act as the MCP client, and compares the two. Milestone 7 adds the two other server primitives to the blog's MCP server, a resource (`blog://posts/{id}`, each post as Markdown) and a prompt (`draft_post`), and slash commands in the agent's chat to use them (`/resources`, `/read`, `/prompts`, `/prompt`). Milestone 8 can protect the blog's MCP endpoint with OAuth 2.1 (`MCP_AUTH_ISSUER`): the blog checks JWT access tokens from an external identity provider, the agent logs in when the blog answers 401, and a development-only authorization server (`npm run auth:dev` in `blog/`) lets the whole flow run locally; no identity provider has been chosen or tried yet, and the REST API stays open.

## Secrets

API keys and tokens never go in Git. They live in `.env.local` files (ignored) locally and in Vercel's environment settings when deployed.

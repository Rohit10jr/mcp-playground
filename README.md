# mcp-playground

A learning project that covers both sides of MCP (Model Context Protocol).

- **`blog/`** — a small blog app (web page, REST API, JSON storage) that exposes its create, read, update and delete operations through its own remote MCP server, so Claude, ChatGPT and other MCP clients can manage posts.
- **`agent/`** — a terminal AI agent (GroqCloud as the LLM) that acts as an MCP host: it connects to the Notion MCP server and to the blog MCP server, discovers their tools and calls them.

## Status

Milestone 1 is built: the blog core, its REST API and a read-only web page (`blog/`). No MCP yet.

## Secrets

API keys and tokens never go in Git. They live in `.env.local` files (ignored) locally and in Vercel's environment settings when deployed.

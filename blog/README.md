# blog

The blog application and its MCP server. Built in milestones 1 to 3.

Planned shape: one Next.js app with a web page, a REST API at `/api/posts` and an MCP endpoint at `/api/mcp`, all thin layers over one posts module. Posts are stored as a single JSON file (a local file in development, Vercel Blob in production).

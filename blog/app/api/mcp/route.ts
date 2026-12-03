import { createMcpHandler } from "mcp-handler";
import { getMcpAuth } from "@/lib/mcp/auth";
import { withOriginCheck } from "@/lib/mcp/origin";
import { registerPostPrompts } from "@/lib/mcp/prompts";
import { registerPostResources } from "@/lib/mcp/resources";
import { registerPostTools } from "@/lib/mcp/tools";
import { getStore } from "@/lib/storage";
import packageJson from "@/package.json";

// The MCP endpoint. Every MCP message is its own HTTP POST of one JSON-RPC
// request, and the handler builds a fresh MCP server for each request: the
// 2026-07-28 spec has no sessions, so nothing is kept between requests and the
// posts live only in the store (the same one the REST API and web page use).
// serverInfo is the name and version the server reports to clients.
const mcpHandler = createMcpHandler(
  (server) => {
    const store = getStore();
    registerPostTools(server, store);
    registerPostResources(server, store);
    registerPostPrompts(server);
  },
  { serverInfo: { name: "blog", version: packageJson.version } },
);

// Two checks run before the MCP server sees a request, in this order:
// 1. Origin: requests sent from a web page on another site are answered 403
//    (see lib/mcp/origin.ts). This is not authentication.
// 2. OAuth, when MCP_AUTH_ISSUER is set: a request without a valid access
//    token for this server is answered 401 (see lib/mcp/auth.ts). Unset, the
//    endpoint stays open as in the earlier milestones.
const handler = withOriginCheck((request) => getMcpAuth().protect(mcpHandler)(request));

// POST carries every MCP message. GET is exported as the mcp-handler docs show:
// clients on the older 2025 protocol may try GET to open a stream, and the
// handler answers 405 because it keeps no sessions or streams.
export { handler as GET, handler as POST };

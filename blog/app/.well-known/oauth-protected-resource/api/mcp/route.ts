import { getMcpAuth } from "@/lib/mcp/auth";

// The protected resource metadata (RFC 9728) for the MCP endpoint at
// /api/mcp, at the path-specific well-known URL: "/.well-known/oauth-
// protected-resource" inserted before the resource's path. This is the URL
// the 401 answer points at. It tells a client which authorization server
// issues tokens for this server. 404 while auth is off.
export function GET(request: Request): Response {
  return getMcpAuth().metadata(request);
}

// CORS preflight for MCP clients that run in a browser.
export function OPTIONS(request: Request): Response {
  return getMcpAuth().metadataOptions(request);
}

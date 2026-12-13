import { getMcpAuth } from "@/lib/mcp/auth";

// The same document at the root well-known URL. A client that is not given
// the URL in a 401 answer tries the path-specific URL first and this one
// second (MCP spec, "Protected Resource Metadata Discovery"). The `resource`
// it names is still the MCP endpoint, the only protected resource here.
// 404 while auth is off.
export function GET(request: Request): Response {
  return getMcpAuth().metadata(request);
}

export function OPTIONS(request: Request): Response {
  return getMcpAuth().metadataOptions(request);
}

import { originValidationResponse } from "@modelcontextprotocol/server";
import { getPublicOrigin } from "mcp-handler";

type Handler = (request: Request) => Promise<Response>;

// Origin check for the MCP endpoint, required by the MCP spec's Streamable
// HTTP transport ("Servers MUST validate the Origin header ... If the Origin
// header is present and invalid, servers MUST respond with HTTP 403").
//
// What it stops: a web page open in the user's browser sending requests to
// this server (browsers add an Origin header naming the page's site, and the
// page cannot change it). Without the check, any site you visit could try to
// list, change or delete posts through the MCP endpoint.
//
// What it does NOT do: it is not authentication. Clients that are not
// browsers (curl, Claude's and ChatGPT's servers, our agent) send no Origin
// header and pass straight through, so anyone who knows the URL can still
// call every tool until OAuth is added in a later milestone. It also does not
// stop DNS rebinding against the local dev server, which would need a Host
// header check as well.
//
// The comparison itself is the MCP SDK's `originValidationResponse`: it
// passes requests without an Origin, rejects unparseable ones (including the
// literal "null" origin) and compares hostnames only, ignoring scheme and port.
export function withOriginCheck(
  handler: Handler,
  allowedOrigins: () => string | undefined = () => process.env.MCP_ALLOWED_ORIGINS,
): Handler {
  return async (request) => {
    const rejected = originValidationResponse(request, allowedHostnames(request, allowedOrigins()));
    return rejected ?? handler(request);
  };
}

// The server's own hostname, plus any listed in MCP_ALLOWED_ORIGINS (a
// comma-separated list such as "https://a.example,https://b.example").
// On Vercel the request reaches the function through Vercel's proxy, so the
// public hostname is read from the X-Forwarded-Host header (mcp-handler's
// getPublicOrigin), with the request URL's own hostname as a fallback.
export function allowedHostnames(request: Request, allowedOrigins = ""): string[] {
  const own = [new URL(getPublicOrigin(request)).hostname, new URL(request.url).hostname];
  const listed = allowedOrigins
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(toHostname);
  return [...new Set([...own, ...listed])];
}

function toHostname(entry: string): string {
  try {
    return new URL(entry).hostname;
  } catch {
    return entry.toLowerCase();
  }
}

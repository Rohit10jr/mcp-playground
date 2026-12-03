// The app's own origin, for the OAuth redirect URI and the CSRF check.
// WEB_AGENT_URL wins when set (recommended in production). Otherwise it is
// derived from the request the way the blog does it (mcp-handler's
// getPublicOrigin): behind Vercel's proxy the public host is in
// X-Forwarded-Host, with X-Forwarded-Proto; without them, the request URL.
// A host that is not a plain hostname[:port] is ignored.
const HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;

export function appOrigin(request: Request, configured?: string): string {
  if (configured) {
    return configured;
  }
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (forwardedHost && HOST.test(forwardedHost)) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    return `${proto === "http" ? "http" : "https"}://${forwardedHost.toLowerCase()}`;
  }
  return new URL(request.url).origin;
}

// Where the authorization server sends the browser back after a login to an
// MCP server. This exact URL is registered with the authorization server.
export function redirectUri(origin: string): string {
  return `${origin}/api/oauth/callback`;
}

// CSRF protection for routes that change something (all POST). Browsers
// send Sec-Fetch-Site and Origin with every POST and a page cannot fake
// them, so a request started by another site is refused. A request with
// neither header did not come from a browser page and is refused too.
export function isSameOrigin(request: Request, origin: string): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") {
    return false;
  }
  const sent = request.headers.get("origin");
  if (sent === null) {
    return false;
  }
  return sent === origin;
}

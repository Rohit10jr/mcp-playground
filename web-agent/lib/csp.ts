// The Content-Security-Policy for the pages. Scripts and styles only from
// this app, and inline ones only with this request's nonce (Next.js adds it
// to its own tags); no frames, no plugins, forms only to this app. Fetches
// go only to this app too: the browser never talks to Groq or an MCP server
// directly. (Development needs 'unsafe-eval' for React's dev tools.)
export function contentSecurityPolicy(nonce: string, { development, https }: { development: boolean; https: boolean }): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

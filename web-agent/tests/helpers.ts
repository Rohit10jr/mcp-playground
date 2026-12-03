import { vi } from "vitest";
import { createSessionToken, SESSION_COOKIE } from "@/lib/session";

export const ORIGIN = "http://localhost:3001";
export const PASSWORD = "correct horse battery";
export const SECRET = "test-secret-that-is-long-enough-0123456789";

export function setEnv(extra: Record<string, string | undefined> = {}): void {
  vi.unstubAllEnvs();
  const env: Record<string, string | undefined> = {
    WEB_AGENT_PASSWORD: PASSWORD,
    SESSION_SECRET: SECRET,
    WEB_AGENT_URL: ORIGIN,
    GROQ_API_KEY: "test-key-not-real",
    NOTION_MCP_URL: undefined,
    BLOG_MCP_URL: undefined,
    ...extra,
  };
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
}

export async function sessionCookieHeader(): Promise<string> {
  return `${SESSION_COOKIE}=${await createSessionToken(SECRET)}`;
}

// A POST as the app's own page sends it.
export function samePost(path: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    body: init.body,
    headers: { origin: ORIGIN, "sec-fetch-site": "same-origin", ...init.headers },
  });
}

export function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

// What the browser would send back after receiving these Set-Cookie headers.
export function jar(headers: string[], before = new Map<string, string>()): Map<string, string> {
  const cookies = new Map(before);
  for (const header of headers) {
    const [pair, ...attributes] = header.split("; ");
    const index = pair.indexOf("=");
    const name = pair.slice(0, index);
    if (attributes.includes("Max-Age=0")) {
      cookies.delete(name);
    } else {
      cookies.set(name, pair.slice(index + 1));
    }
  }
  return cookies;
}

export function cookieHeader(cookies: Map<string, string>): string {
  return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

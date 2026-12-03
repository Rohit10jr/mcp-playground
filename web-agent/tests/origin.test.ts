import { describe, expect, it } from "vitest";
import { appOrigin, isSameOrigin, redirectUri } from "@/lib/origin";

describe("appOrigin and redirectUri", () => {
  it("uses WEB_AGENT_URL when it is set", () => {
    const request = new Request("http://internal:3001/api/oauth/start", { headers: { "x-forwarded-host": "evil.example" } });
    expect(redirectUri(appOrigin(request, "https://agent.example.com"))).toBe("https://agent.example.com/api/oauth/callback");
  });

  it("uses the forwarded host and protocol behind a proxy", () => {
    const request = new Request("http://internal:3001/x", {
      headers: { "x-forwarded-host": "my-app.vercel.app, other", "x-forwarded-proto": "https" },
    });
    expect(appOrigin(request)).toBe("https://my-app.vercel.app");
  });

  it("keeps http for a local forwarded host", () => {
    const request = new Request("http://localhost:3001/x", {
      headers: { "x-forwarded-host": "localhost:3001", "x-forwarded-proto": "http" },
    });
    expect(redirectUri(appOrigin(request))).toBe("http://localhost:3001/api/oauth/callback");
  });

  it("ignores a forwarded host that is not a plain host name", () => {
    const request = new Request("http://localhost:3001/x", { headers: { "x-forwarded-host": "evil.example/path?" } });
    expect(appOrigin(request)).toBe("http://localhost:3001");
  });
});

describe("isSameOrigin (CSRF check)", () => {
  const origin = "https://agent.example.com";
  const post = (headers: Record<string, string>) => new Request(`${origin}/api/chat`, { method: "POST", headers });

  it("accepts a same-origin request", () => {
    expect(isSameOrigin(post({ origin, "sec-fetch-site": "same-origin" }), origin)).toBe(true);
    expect(isSameOrigin(post({ origin }), origin)).toBe(true);
  });

  it("refuses a request from another site", () => {
    expect(isSameOrigin(post({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }), origin)).toBe(false);
    expect(isSameOrigin(post({ origin, "sec-fetch-site": "same-site" }), origin)).toBe(false);
    expect(isSameOrigin(post({ origin: "https://evil.example" }), origin)).toBe(false);
  });

  it("refuses a request without an Origin header", () => {
    expect(isSameOrigin(post({}), origin)).toBe(false);
  });
});

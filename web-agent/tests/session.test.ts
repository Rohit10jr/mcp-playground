import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { parseCookies, serializeCookie } from "@/lib/cookies";
import { deriveKey } from "@/lib/keys";
import { LoginLimiter, clientKey } from "@/lib/rate-limit";
import {
  createSessionToken,
  passwordMatches,
  SESSION_TTL_SECONDS,
  sessionCookie,
  sessionFromRequest,
  verifySessionToken,
} from "@/lib/session";

const SECRET = "a".repeat(40);
const OTHER = "b".repeat(40);

describe("session token", () => {
  it("accepts a token it signed and gives each session its own id", async () => {
    const first = await verifySessionToken(await createSessionToken(SECRET), SECRET);
    const second = await verifySessionToken(await createSessionToken(SECRET), SECRET);
    expect(first?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(second?.id).not.toBe(first?.id);
  });

  it("refuses an expired token", async () => {
    const now = 1_700_000_000;
    const token = await createSessionToken(SECRET, now);
    expect(await verifySessionToken(token, SECRET, now + SESSION_TTL_SECONDS - 10)).toBeDefined();
    expect(await verifySessionToken(token, SECRET, now + SESSION_TTL_SECONDS + 10)).toBeUndefined();
  });

  it("refuses a tampered token", async () => {
    const token = await createSessionToken(SECRET);
    const [header, payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), sub: "x" })).toString(
      "base64url",
    );
    expect(await verifySessionToken(`${header}.${forged}.${signature}`, SECRET)).toBeUndefined();
    expect(await verifySessionToken(`${token}x`, SECRET)).toBeUndefined();
  });

  it("refuses a token signed with another secret", async () => {
    expect(await verifySessionToken(await createSessionToken(OTHER), SECRET)).toBeUndefined();
  });

  it("refuses a token made with the same secret for another purpose", async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("x")
      .setExpirationTime("1h")
      .sign(deriveKey(SECRET, "approval"));
    expect(await verifySessionToken(token, SECRET)).toBeUndefined();
  });

  it("is read from the request's cookie", async () => {
    const token = await createSessionToken(SECRET);
    const request = new Request("http://localhost/api/chat", { headers: { cookie: `other=1; wa_session=${token}` } });
    expect(await sessionFromRequest(request, SECRET)).toBeDefined();
    expect(await sessionFromRequest(new Request("http://localhost/api/chat"), SECRET)).toBeUndefined();
  });

  it("sets an HttpOnly, SameSite=Lax cookie, Secure in production", () => {
    expect(sessionCookie("t", true)).toBe(`wa_session=t; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`);
    expect(sessionCookie("t", false)).not.toContain("Secure");
  });
});

describe("passwordMatches", () => {
  it("compares the whole password", () => {
    expect(passwordMatches("correct horse", "correct horse")).toBe(true);
    expect(passwordMatches("correct hors", "correct horse")).toBe(false);
    expect(passwordMatches("", "correct horse")).toBe(false);
  });
});

describe("LoginLimiter", () => {
  it("blocks a client after five failures until the window has passed", () => {
    const limiter = new LoginLimiter({ maxFailures: 5, windowMs: 60_000 });
    for (let i = 0; i < 5; i++) {
      expect(limiter.retryAfter("ip", 1000)).toBe(0);
      limiter.recordFailure("ip", 1000);
    }
    expect(limiter.retryAfter("ip", 1000)).toBe(60);
    expect(limiter.retryAfter("other", 1000)).toBe(0);
    expect(limiter.retryAfter("ip", 61_001)).toBe(0);
  });

  it("forgets the failures after a successful login", () => {
    const limiter = new LoginLimiter({ maxFailures: 2 });
    limiter.recordFailure("ip");
    limiter.recordFailure("ip");
    limiter.reset("ip");
    expect(limiter.retryAfter("ip")).toBe(0);
  });

  it("keeps its memory bounded", () => {
    const limiter = new LoginLimiter({ maxEntries: 3, windowMs: 1000 });
    for (let i = 0; i < 10; i++) {
      limiter.recordFailure(`ip${i}`, 0);
    }
    expect(limiter.retryAfter("ip9", 0)).toBe(0);
  });

  it("uses the first X-Forwarded-For address as the client key", () => {
    expect(clientKey(new Request("http://x/", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } }))).toBe("1.2.3.4");
    expect(clientKey(new Request("http://x/"))).toBe("local");
  });
});

describe("cookies", () => {
  it("serializes and parses", () => {
    expect(serializeCookie("a", "b", { path: "/api", maxAge: 0, httpOnly: false })).toBe("a=b; Path=/api; Max-Age=0; SameSite=Lax");
    expect(parseCookies("a=1; b=x=y; a=2;junk")).toEqual(new Map([["a", "1"], ["b", "x=y"]]));
  });
});

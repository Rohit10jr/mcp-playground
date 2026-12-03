import { describe, expect, it } from "vitest";
import { redact, redactBody } from "../src/oauth.ts";

describe("redaction", () => {
  it("hides secret fields at any depth", () => {
    expect(
      redact({
        access_token: "at-1",
        token_type: "Bearer",
        nested: [{ refresh_token: "rt-1", client_secret: "s", Authorization: "Bearer at-1", scope: "default" }],
      }),
    ).toEqual({
      access_token: "[redacted]",
      token_type: "Bearer",
      nested: [{ refresh_token: "[redacted]", client_secret: "[redacted]", Authorization: "[redacted]", scope: "default" }],
    });
  });

  it("hides the code and verifier in a token request form", () => {
    expect(redactBody("grant_type=authorization_code&code=abc&code_verifier=xyz&client_id=c1")).toBe(
      "grant_type=authorization_code&code=[redacted]&code_verifier=[redacted]&client_id=c1",
    );
  });
});

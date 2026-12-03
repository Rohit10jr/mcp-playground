import { describe, expect, it } from "vitest";
import { MemoryLoginStore } from "../src/login-store.ts";

const URL_A = "https://a.test/mcp";

describe("MemoryLoginStore", () => {
  it("starts empty and records changes", () => {
    const store = new MemoryLoginStore(URL_A);
    expect(store.read()).toEqual({ serverUrl: URL_A });
    expect(store.changed).toBe(false);
    expect(store.snapshot()).toBeUndefined();

    store.update({ clientInformation: { client_id: "c1" } });
    store.update({ tokens: { access_token: "at", token_type: "Bearer" } });
    expect(store.changed).toBe(true);
    expect(store.snapshot()).toEqual({
      serverUrl: URL_A,
      clientInformation: { client_id: "c1" },
      tokens: { access_token: "at", token_type: "Bearer" },
    });
  });

  it("drops fields set to undefined and forgets everything on delete", () => {
    const store = new MemoryLoginStore(URL_A, { serverUrl: URL_A, clientInformation: { client_id: "c1" } });
    store.update({ clientInformation: undefined });
    expect(store.read()).toEqual({ serverUrl: URL_A });
    store.update({ tokens: { access_token: "at", token_type: "Bearer" } });
    store.delete();
    expect(store.snapshot()).toBeUndefined();
  });

  it("ignores a login stored for another URL", () => {
    const store = new MemoryLoginStore(URL_A, { serverUrl: "https://b.test/mcp", clientInformation: { client_id: "c1" } });
    expect(store.read()).toEqual({ serverUrl: URL_A });
  });
});

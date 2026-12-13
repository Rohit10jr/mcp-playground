import { describe, expect, it } from "vitest";
import { parseCommand, splitWords } from "../src/commands.ts";

describe("parseCommand", () => {
  it("leaves ordinary messages for the model", () => {
    expect(parseCommand("list my posts")).toBeUndefined();
    expect(parseCommand("  what is /read for?")).toBeUndefined();
  });

  it("parses the commands without arguments", () => {
    expect(parseCommand("/help")).toEqual({ type: "help" });
    expect(parseCommand(" /exit ")).toEqual({ type: "exit" });
    expect(parseCommand("/tools")).toEqual({ type: "tools" });
    expect(parseCommand("/resources")).toEqual({ type: "resources" });
    expect(parseCommand("/prompts")).toEqual({ type: "prompts" });
  });

  it("rejects arguments to commands that take none", () => {
    expect(parseCommand("/resources blog")).toEqual({ type: "invalid", message: "/resources takes no arguments." });
  });

  it("parses /read with one URI", () => {
    expect(parseCommand("/read blog://posts/abc")).toEqual({ type: "read", uri: "blog://posts/abc" });
    expect(parseCommand("/read")).toMatchObject({ type: "invalid", message: expect.stringContaining("Usage: /read") });
    expect(parseCommand("/read a b")).toMatchObject({ type: "invalid" });
  });

  it("parses /prompt with key=value arguments, quoted values included", () => {
    expect(parseCommand('/prompt blog__draft_post topic="MCP resources" tone=playful')).toEqual({
      type: "prompt",
      name: "blog__draft_post",
      args: { topic: "MCP resources", tone: "playful" },
    });
    expect(parseCommand("/prompt draft_post")).toEqual({ type: "prompt", name: "draft_post", args: {} });
    expect(parseCommand("/prompt draft_post note=a=b")).toEqual({
      type: "prompt",
      name: "draft_post",
      args: { note: "a=b" },
    });
  });

  it("rejects a /prompt without a name or with malformed arguments", () => {
    expect(parseCommand("/prompt")).toMatchObject({ type: "invalid", message: expect.stringContaining("Usage") });
    expect(parseCommand("/prompt topic=x")).toMatchObject({ type: "invalid", message: expect.stringContaining("Usage") });
    expect(parseCommand("/prompt draft_post MCP")).toEqual({ type: "invalid", message: 'Expected key=value, got "MCP".' });
    expect(parseCommand("/prompt draft_post =x")).toEqual({ type: "invalid", message: 'Expected key=value, got "=x".' });
    expect(parseCommand("/prompt draft_post a=1 a=2")).toEqual({ type: "invalid", message: '"a" is given twice.' });
    expect(parseCommand('/prompt draft_post topic="open')).toEqual({ type: "invalid", message: "Missing closing \"." });
  });

  it("names an unknown command", () => {
    expect(parseCommand("/frobnicate")).toEqual({
      type: "invalid",
      message: "Unknown command /frobnicate. Type /help for the list.",
    });
  });
});

describe("splitWords", () => {
  it("splits on whitespace and keeps quoted spaces", () => {
    expect(splitWords("a  b\t'c d' e\"f g\"")).toEqual(["a", "b", "c d", "ef g"]);
    expect(splitWords('x=""')).toEqual(["x="]);
  });
});

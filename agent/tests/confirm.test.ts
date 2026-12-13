import type { ToolAnnotations } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { confirmationQuestion, isYes, needsConfirmation } from "../src/confirm.ts";

describe("needsConfirmation", () => {
  const cases: [string, ToolAnnotations | undefined, boolean][] = [
    ["read-only", { readOnlyHint: true }, false],
    ["read-only, even if also marked destructive", { readOnlyHint: true, destructiveHint: true }, false],
    ["destructive", { readOnlyHint: false, destructiveHint: true }, true],
    ["not destructive (additive)", { readOnlyHint: false, destructiveHint: false }, false],
    ["destructiveHint absent: spec default is true", { readOnlyHint: false }, true],
    ["no hints at all", {}, true],
    ["no annotations object", undefined, true],
  ];

  it.each(cases)("%s", (_label, annotations, expected) => {
    expect(needsConfirmation(annotations)).toBe(expected);
  });
});

describe("confirmationQuestion", () => {
  it("shows the prefixed tool name and the arguments", () => {
    expect(confirmationQuestion("blog__delete_post", { id: "abc" })).toBe(
      'Allow blog__delete_post {"id":"abc"}? [y/N] ',
    );
  });
});

describe("isYes", () => {
  it.each(["y", "Y", "yes", " YES "])("accepts %j", (answer) => {
    expect(isYes(answer)).toBe(true);
  });

  it.each(["", "n", "no", "yep", "sure"])("rejects %j", (answer) => {
    expect(isYes(answer)).toBe(false);
  });
});

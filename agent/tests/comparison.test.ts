import { describe, expect, it } from "vitest";
import type { BuiltinSummary } from "../src/builtin-mcp.ts";
import {
  builtinResult,
  formatBuiltin,
  formatComparison,
  formatOursFooter,
  parseCompareArgs,
  UsageError,
} from "../src/comparison.ts";

const url = "https://mcp.deepwiki.com/mcp";

describe("parseCompareArgs", () => {
  it("reads the URL, label, tools and prompt", () => {
    expect(
      parseCompareArgs(["--url", url, "--label", "deepwiki", "--tools", "read_wiki_structure", "list", "the topics"], {}),
    ).toEqual({
      url,
      label: "deepwiki",
      prompt: "list the topics",
      sides: ["ours", "builtin"],
      yes: false,
      allowedTools: ["read_wiki_structure"],
    });
  });

  it("takes the URL from PUBLIC_MCP_URL and defaults the label", () => {
    expect(parseCompareArgs(["hi"], { PUBLIC_MCP_URL: url })).toEqual({
      url,
      label: "remote",
      prompt: "hi",
      sides: ["ours", "builtin"],
      yes: false,
    });
  });

  it("runs one side with --only and approves with --yes", () => {
    expect(parseCompareArgs(["--url", url, "--only", "builtin", "hi"], {})).toMatchObject({ sides: ["builtin"] });
    expect(parseCompareArgs(["--url", url, "--only", "ours", "--yes", "hi"], {})).toMatchObject({
      sides: ["ours"],
      yes: true,
    });
  });

  it("accepts a localhost URL: only the built-in side refuses it", () => {
    expect(parseCompareArgs(["--url", "http://localhost:3000/api/mcp", "hi"], {})).toMatchObject({
      url: "http://localhost:3000/api/mcp",
    });
  });

  it("returns help for --help", () => {
    expect(parseCompareArgs(["--help"], {})).toBe("help");
  });

  it.each([
    [["hi"], "No MCP server URL: pass --url <url> or set PUBLIC_MCP_URL."],
    [["--url", url], "No prompt: put it in quotes after the options."],
    [["--url", "not a url", "hi"], "Not a valid URL: not a url"],
    [["--url", url, "--only", "both", "hi"], '--only must be "ours" or "builtin", got "both".'],
    [["--url", url, "--label", "my server", "hi"], '--label may only contain letters, digits, "_" and "-", got "my server".'],
  ])("rejects %j", (argv, message) => {
    expect(() => parseCompareArgs(argv, {})).toThrow(new UsageError(message));
  });

  it("rejects unknown options", () => {
    expect(() => parseCompareArgs(["--url", url, "--nope", "hi"], {})).toThrow(UsageError);
  });
});

const summary: BuiltinSummary = {
  status: "completed",
  answer: "1 Overview, 2 Configuration",
  toolsDiscovered: ["read_wiki_structure"],
  calls: [
    {
      server: "deepwiki",
      name: "read_wiki_structure",
      arguments: '{"repoName":"expressjs/cors"}',
      output: '{"result":"Available pages..."}',
    },
  ],
  approvalRequests: [],
  usage: { inputTokens: 709, outputTokens: 241, totalTokens: 950 },
  elapsedMs: 1889,
};

describe("formatBuiltin", () => {
  it("prints what the response reveals", () => {
    expect(formatBuiltin(summary)).toEqual([
      "  Groq's MCP client discovered: read_wiki_structure",
      '  -> read_wiki_structure {"repoName":"expressjs/cors"}  (called by Groq)',
      '  <- read_wiki_structure: {"result":"Available pages..."}',
      "agent> 1 Overview, 2 Configuration",
      "  1 request to Groq, 950 tokens (709 in, 241 out), 1.9 s",
    ]);
  });

  it("shows failed calls, approval requests and an unfinished status", () => {
    const lines = formatBuiltin({
      ...summary,
      status: "incomplete",
      answer: "",
      calls: [{ server: "s", name: "t", arguments: "{}", error: "boom" }],
      approvalRequests: [{ server: "s", name: "delete_post", arguments: '{"id":"p1"}' }],
      usage: undefined,
    });
    expect(lines).toEqual([
      "  Groq's MCP client discovered: read_wiki_structure",
      "  -> t {}  (called by Groq)",
      "  !! t failed: boom",
      '  ?? delete_post {"id":"p1"} waits for approval (not sent)',
      "  Response status: incomplete",
      "agent> (no answer text)",
      "  1 request to Groq, tokens not reported, 1.9 s",
    ]);
  });
});

describe("formatOursFooter", () => {
  it("prints requests, tokens and time", () => {
    expect(formatOursFooter({ ok: true, requestsToGroq: 2, toolCalls: 1, totalTokens: 1234, elapsedMs: 3210 })).toBe(
      "  2 requests to Groq, 1234 tokens, 3.2 s (including connecting to the MCP server)",
    );
  });
});

describe("formatComparison", () => {
  const ours = { ok: true as const, requestsToGroq: 2, toolCalls: 1, totalTokens: 1234, elapsedMs: 3210 };

  it("lines up both sides in a table", () => {
    expect(formatComparison(ours, builtinResult(summary))).toEqual([
      "                            A. our loop                  B. Groq built-in",
      "  MCP client runs in        this program                 Groq's servers",
      "  Requests we sent to Groq  2                            1",
      "  MCP tool calls            1 (sent by us)               1 (sent by Groq)",
      "  Tokens (Groq usage)       1234                         950",
      "  Time                      3.2 s                        1.9 s",
      "  Steps visible             each one, as it happens      afterwards, in the response",
      "  Confirmation possible     yes, we ask before the call  not with require_approval never",
    ]);
  });

  it("marks a side that failed or was not run", () => {
    const lines = formatComparison(undefined, { ok: false, error: "refused" });
    expect(lines[2]).toBe("  Requests we sent to Groq  not run                      failed");
    expect(lines[5]).toBe("  Time                      not run                      failed");
  });
});

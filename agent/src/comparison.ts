import { parseArgs } from "node:util";
import type { BuiltinSummary } from "./builtin-mcp.ts";
import { parseToolList } from "./config.ts";

export const COMPARE_USAGE = `Usage:
  npm run compare -- --url <public MCP server URL> [options] "<prompt>"

Runs the prompt twice against the same MCP server:
  A. our loop: this program is the MCP client (src/loop.ts)
  B. Groq built-in: Groq's servers are the MCP client (src/builtin-mcp.ts)

Options:
  --url <url>        the MCP server; default: PUBLIC_MCP_URL
  --label <name>     a short name for the server (default: remote)
  --tools <a,b>      only offer these tools, on both sides
  --only ours|builtin  run one side only
  --yes              our loop: approve tools that need confirmation
                     (without it they are declined: there is no one to ask)`;

export type Side = "ours" | "builtin";

export type CompareOptions = {
  url: string;
  label: string;
  prompt: string;
  sides: Side[];
  yes: boolean;
  allowedTools?: string[];
};

export class UsageError extends Error {}

export function parseCompareArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CompareOptions | "help" {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        url: { type: "string" },
        label: { type: "string" },
        tools: { type: "string" },
        only: { type: "string" },
        yes: { type: "boolean", short: "y" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (values.help) {
    return "help";
  }

  const url = values.url || env.PUBLIC_MCP_URL;
  if (!url) {
    throw new UsageError("No MCP server URL: pass --url <url> or set PUBLIC_MCP_URL.");
  }
  try {
    new URL(url);
  } catch {
    throw new UsageError(`Not a valid URL: ${url}`);
  }
  const prompt = positionals.join(" ").trim();
  if (prompt === "") {
    throw new UsageError("No prompt: put it in quotes after the options.");
  }
  const only = values.only;
  if (only !== undefined && only !== "ours" && only !== "builtin") {
    throw new UsageError(`--only must be "ours" or "builtin", got "${only}".`);
  }
  const label = values.label ?? "remote";
  if (!/^[A-Za-z0-9_-]+$/.test(label)) {
    throw new UsageError(`--label may only contain letters, digits, "_" and "-", got "${label}".`);
  }
  const allowedTools = parseToolList(values.tools);

  return {
    url,
    label,
    prompt,
    sides: only ? [only] : ["ours", "builtin"],
    yes: values.yes === true,
    ...(allowedTools ? { allowedTools } : {}),
  };
}

// What each side measured. `requestsToGroq` counts the requests we sent;
// `toolCalls` the MCP tools/call requests made, by us or by Groq.
export type SideResult =
  | { ok: true; requestsToGroq: number; toolCalls: number; totalTokens?: number; elapsedMs: number }
  | { ok: false; error: string };

export function builtinResult(summary: BuiltinSummary): SideResult {
  return {
    ok: true,
    requestsToGroq: 1,
    toolCalls: summary.calls.length,
    ...(summary.usage ? { totalTokens: summary.usage.totalTokens } : {}),
    elapsedMs: summary.elapsedMs,
  };
}

// Everything the response tells us about what Groq's MCP client did, printed
// in the same style as our loop's steps. It all arrives at once, at the end.
export function formatBuiltin(summary: BuiltinSummary): string[] {
  const lines = [`  Groq's MCP client discovered: ${summary.toolsDiscovered.join(", ") || "(not reported)"}`];
  for (const call of summary.calls) {
    lines.push(`  -> ${call.name} ${call.arguments}  (called by Groq)`);
    if (call.error !== undefined) {
      lines.push(`  !! ${call.name} failed: ${call.error}`);
    } else {
      lines.push(`  <- ${call.name}: ${call.output ?? "(no output)"}`);
    }
  }
  for (const request of summary.approvalRequests) {
    lines.push(`  ?? ${request.name} ${request.arguments} waits for approval (not sent)`);
  }
  if (summary.status !== "completed") {
    lines.push(`  Response status: ${summary.status}`);
  }
  lines.push(`agent> ${summary.answer || "(no answer text)"}`);
  const usage = summary.usage
    ? `${summary.usage.totalTokens} tokens (${summary.usage.inputTokens} in, ${summary.usage.outputTokens} out)`
    : "tokens not reported";
  lines.push(`  1 request to Groq, ${usage}, ${seconds(summary.elapsedMs)}`);
  return lines;
}

export function formatOursFooter(result: SideResult): string {
  if (!result.ok) {
    return `  ${result.error}`;
  }
  const tokens = result.totalTokens !== undefined ? `${result.totalTokens} tokens` : "tokens not reported";
  return `  ${plural(result.requestsToGroq, "request")} to Groq, ${tokens}, ${seconds(result.elapsedMs)} (including connecting to the MCP server)`;
}

// The side-by-side table. A side that was not run, or failed, shows "-" in
// the measured rows; the descriptive rows hold either way.
export function formatComparison(ours: SideResult | undefined, builtin: SideResult | undefined): string[] {
  const measured = (result: SideResult | undefined, value: (ok: Extract<SideResult, { ok: true }>) => string) =>
    result === undefined ? "not run" : result.ok ? value(result) : "failed";
  const rows: [string, string, string][] = [
    ["", "A. our loop", "B. Groq built-in"],
    ["MCP client runs in", "this program", "Groq's servers"],
    ["Requests we sent to Groq", measured(ours, (r) => String(r.requestsToGroq)), measured(builtin, (r) => String(r.requestsToGroq))],
    ["MCP tool calls", measured(ours, (r) => `${r.toolCalls} (sent by us)`), measured(builtin, (r) => `${r.toolCalls} (sent by Groq)`)],
    [
      "Tokens (Groq usage)",
      measured(ours, (r) => (r.totalTokens !== undefined ? String(r.totalTokens) : "-")),
      measured(builtin, (r) => (r.totalTokens !== undefined ? String(r.totalTokens) : "-")),
    ],
    ["Time", measured(ours, (r) => seconds(r.elapsedMs)), measured(builtin, (r) => seconds(r.elapsedMs))],
    ["Steps visible", "each one, as it happens", "afterwards, in the response"],
    ["Confirmation possible", "yes, we ask before the call", "not with require_approval never"],
  ];
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => `  ${row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd()}`);
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function heading(title: string): string {
  return `=== ${title} ${"=".repeat(Math.max(3, 60 - title.length))}`;
}

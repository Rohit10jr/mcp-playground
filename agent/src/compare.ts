import { askWithRemoteMcp, fetchTransport, isLocalUrl, NOT_PUBLIC_HINT } from "./builtin-mcp.ts";
import {
  builtinResult,
  COMPARE_USAGE,
  formatBuiltin,
  formatComparison,
  formatOursFooter,
  heading,
  parseCompareArgs,
  type CompareOptions,
  type SideResult,
} from "./comparison.ts";
import { loadConfig } from "./config.ts";
import type { AskUser } from "./confirm.ts";
import { describeTools, formatEvent } from "./display.ts";
import { GroqLlm } from "./llm.ts";
import { newConversation, runTurn } from "./loop.ts";
import { connectServers, errorMessage, type McpConnections } from "./mcp.ts";

// An experiment: the same prompt, the same MCP server, two places for the
// MCP client. See "Two places the MCP client can live" in README.md.
async function main(): Promise<number> {
  let options: CompareOptions | "help";
  try {
    options = parseCompareArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${errorMessage(error)}\n\n${COMPARE_USAGE}`);
    return 2;
  }
  if (options === "help") {
    console.log(COMPARE_USAGE);
    return 0;
  }

  const config = loadConfig();
  if (!config.groqApiKey) {
    console.error("GROQ_API_KEY is not set: copy .env.example to .env.local in agent/ and put your Groq API key there.");
    return 1;
  }
  console.log(`Model: ${config.model} (Groq)   MCP server: ${options.label}  ${options.url}`);
  console.log(`Prompt: ${options.prompt}`);

  let ours: SideResult | undefined;
  let builtin: SideResult | undefined;

  if (options.sides.includes("ours")) {
    console.log(`\n${heading("A. Our loop: this program is the MCP client")}`);
    ours = await runOurs(options, config.groqApiKey, config.model);
    console.log(formatOursFooter(ours));
  }

  if (options.sides.includes("builtin")) {
    console.log(`\n${heading("B. Groq built-in: Groq's servers are the MCP client")}`);
    builtin = await runBuiltin(options, config.groqApiKey, config.model);
  }

  console.log(`\n${heading("Side by side")}`);
  formatComparison(ours, builtin).forEach((line) => console.log(line));
  return (ours && !ours.ok) || (builtin && !builtin.ok) ? 1 : 0;
}

// A: everything from src/main.ts, with no chat. We connect, list the tools,
// call Groq, run each tool call through MCP ourselves and call Groq again.
async function runOurs(options: CompareOptions, apiKey: string, model: string): Promise<SideResult> {
  const started = Date.now();
  let mcp: McpConnections;
  try {
    mcp = await connectServers([
      {
        name: options.label,
        url: options.url,
        auth: "none",
        ...(options.allowedTools ? { allowedTools: options.allowedTools } : {}),
      },
    ]);
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }

  try {
    console.log("Tools (discovered by our MCP client):");
    describeTools(mcp).forEach((line) => console.log(line));

    // There is no one at the keyboard in this script, so a tool that needs
    // confirmation is declined unless --yes was given. Being able to make
    // this decision at all is something only the host that runs the loop has.
    const confirm: AskUser = async (question) => {
      console.log(`${question}${options.yes ? "yes (--yes)" : "no (pass --yes to approve)"}`);
      return options.yes;
    };
    const llm = new GroqLlm(apiKey, model);
    let toolCalls = 0;
    const answer = await runTurn(newConversation([options.label]), options.prompt, {
      llm,
      mcp,
      confirm,
      onEvent: (event) => {
        if (event.type === "tool_call") {
          toolCalls++;
        }
        formatEvent(event, false).forEach((line) => console.log(line));
      },
    });
    console.log(`agent> ${answer}`);
    return {
      ok: true,
      requestsToGroq: llm.usage.requests,
      toolCalls,
      totalTokens: llm.usage.totalTokens,
      elapsedMs: Date.now() - started,
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  } finally {
    await mcp.close();
  }
}

// B: one HTTP request. We never talk to the MCP server; Groq does.
async function runBuiltin(options: CompareOptions, apiKey: string, model: string): Promise<SideResult> {
  if (isLocalUrl(options.url)) {
    const error = `Not sent: ${options.url} is not a public address. ${NOT_PUBLIC_HINT}`;
    console.log(`  ${error}`);
    return { ok: false, error };
  }
  try {
    const summary = await askWithRemoteMcp(
      options.prompt,
      { label: options.label, url: options.url, ...(options.allowedTools ? { allowedTools: options.allowedTools } : {}) },
      { model, transport: fetchTransport(apiKey) },
    );
    formatBuiltin(summary).forEach((line) => console.log(line));
    return builtinResult(summary);
  } catch (error) {
    const message = errorMessage(error);
    console.log(`  ${message}`);
    return { ok: false, error: message };
  }
}

process.exitCode = await main().catch((error: unknown) => {
  console.error(errorMessage(error));
  return 1;
});

import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { parseCommand } from "./commands.ts";
import { loadConfig } from "./config.ts";
import { isYes, type AskUser } from "./confirm.ts";
import { describeProblems, describeServers, describeTools, formatEvent } from "./display.ts";
import { runCommand } from "./host-commands.ts";
import { GroqLlm, LlmError, type Message } from "./llm.ts";
import { newConversation, runTurn, type LoopDeps } from "./loop.ts";
import { connectServers, errorMessage, httpTransports, type McpConnections } from "./mcp.ts";
import { loggingFetch } from "./oauth.ts";
import { openInBrowser, terminalOAuth } from "./oauth-terminal.ts";
import { deleteAllLogins } from "./token-store.ts";

const USAGE = `Usage:
  npm start                         chat in the terminal
  npm start -- "list my posts"      answer one message and exit
  npm start -- --prompt "..."       the same, as a flag

Options:
  --verbose   print every LLM request and reply, every MCP call and every
              HTTP request (tokens and codes shown as [redacted])
  --yes       one-shot mode: approve tools that need confirmation
  --logout    delete the stored OAuth logins (agent/.tokens/) and exit`;

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        prompt: { type: "string", short: "p" },
        verbose: { type: "boolean", short: "v" },
        yes: { type: "boolean", short: "y" },
        logout: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
    });
  } catch (error) {
    console.error(`${errorMessage(error)}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }

  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(errorMessage(error));
    return 2;
  }

  if (values.logout) {
    // Deletes the tokens and the client registration; the next start logs
    // in through the browser again.
    const deleted = deleteAllLogins(config.oauth.tokensDir);
    console.log(deleted.length ? `Deleted ${deleted.join(", ")}` : `No stored logins in ${config.oauth.tokensDir}.`);
    return 0;
  }

  const verbose = values.verbose === true || config.verbose;
  const prompt = values.prompt ?? (positionals.length > 0 ? positionals.join(" ") : undefined);

  if (!config.groqApiKey) {
    console.error("GROQ_API_KEY is not set: copy .env.example to .env.local in agent/ and put your Groq API key there.");
    return 1;
  }

  let mcp: McpConnections;
  try {
    mcp = await connectServers(config.servers, {
      createTransport: httpTransports(verbose ? loggingFetch(fetch, (line) => console.log(line)) : undefined),
      oauth: terminalOAuth({ ...config.oauth, openBrowser: openInBrowser, log: (line) => console.log(line) }),
    });
  } catch (error) {
    console.error(errorMessage(error));
    return 1;
  }

  try {
    console.log(`Model: ${config.model} (Groq)`);
    console.log("Connected MCP servers:");
    describeServers(mcp).forEach((line) => console.log(line));
    describeProblems(mcp).forEach((line) => console.log(line));
    console.log("Tools:");
    describeTools(mcp).forEach((line) => console.log(line));

    const base = {
      llm: new GroqLlm(config.groqApiKey, config.model),
      mcp,
      onEvent: (event) => formatEvent(event, verbose).forEach((line) => console.log(line)),
    } satisfies Omit<LoopDeps, "confirm">;

    if (prompt !== undefined) {
      return await oneShot(prompt, base, values.yes === true);
    }
    await chat(base, mcp);
    return 0;
  } finally {
    await mcp.close();
  }
}

async function oneShot(prompt: string, base: Omit<LoopDeps, "confirm">, yes: boolean): Promise<number> {
  const rl = process.stdin.isTTY && !yes ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  const confirm: AskUser = async (question) => {
    if (yes) {
      console.log(`${question}yes (--yes)`);
      return true;
    }
    if (rl) {
      return isYes(await rl.question(question));
    }
    console.log(`${question}no (stdin is not a terminal; pass --yes to approve)`);
    return false;
  };

  try {
    const answer = await runTurn(newConversation(serverNames(base.mcp)), prompt, { ...base, confirm });
    console.log(`agent> ${answer}`);
    return 0;
  } catch (error) {
    console.error(error instanceof LlmError ? error.message : errorMessage(error));
    return 1;
  } finally {
    rl?.close();
  }
}

async function chat(base: Omit<LoopDeps, "confirm">, mcp: McpConnections): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new Promise<null>((resolve) => rl.once("close", () => resolve(null)));
  rl.on("SIGINT", () => rl.close());
  // Resolves to null once the user presses Ctrl+D or Ctrl+C.
  const ask = (question: string) => Promise.race([rl.question(question).catch(() => null), closed]);
  const confirm: AskUser = async (question) => isYes((await ask(question)) ?? "");
  const history = newConversation(serverNames(mcp));

  console.log("Type a message, /help for commands, /exit to quit.");
  for (;;) {
    const line = await ask("you> ");
    if (line === null) {
      break;
    }
    const text = line.trim();
    if (text === "") {
      continue;
    }
    // Slash commands are for the host: they list or read resources, fetch
    // prompts and so on, and never reach the model as typed text.
    const command = parseCommand(text);
    if (command?.type === "exit") {
      break;
    }
    let turn: string | Message[] = text;
    if (command) {
      const outcome = await runCommand(command, mcp, history);
      outcome.lines.forEach((outputLine) => console.log(outputLine));
      if (!outcome.turn) {
        continue;
      }
      turn = outcome.turn;
    }
    try {
      const answer = await runTurn(history, turn, { ...base, confirm });
      console.log(`agent> ${answer}`);
    } catch (error) {
      console.error(error instanceof LlmError ? error.message : `Error: ${errorMessage(error)}`);
    }
  }
  rl.close();
  console.log();
}

function serverNames(mcp: McpConnections): string[] {
  return mcp.servers.map(({ config }) => config.name);
}

process.exitCode = await main().catch((error: unknown) => {
  console.error(errorMessage(error));
  return 1;
});

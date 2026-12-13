import type { GetPromptResult, ReadResourceResult } from "@modelcontextprotocol/client";
import { HELP, type Command } from "./commands.ts";
import { compact, describeTools } from "./display.ts";
import type { Message } from "./llm.ts";
import { CommandError, errorMessage, type Listing, type McpConnections } from "./mcp.ts";
import { textSize } from "./tools.ts";

// What a command printed, and for /prompt the messages to run through the
// agent loop as the user's turn.
export type CommandOutcome = { lines: string[]; turn?: Message[] };

// Runs a slash command. It never throws: a server without the capability, an
// unknown URI or prompt, or a server error becomes a line of text.
export async function runCommand(
  command: Exclude<Command, { type: "exit" }>,
  mcp: McpConnections,
  history: Message[],
): Promise<CommandOutcome> {
  try {
    switch (command.type) {
      case "help":
        return { lines: HELP };
      case "invalid":
        return { lines: [command.message] };
      case "tools":
        return { lines: describeTools(mcp) };
      case "resources":
        return { lines: await describeResources(mcp) };
      case "prompts":
        return { lines: await describePrompts(mcp) };
      case "read":
        return { lines: await readIntoConversation(mcp, history, command.uri) };
      case "prompt":
        return await promptTurn(mcp, command.name, command.args);
    }
  } catch (error) {
    return { lines: [error instanceof CommandError ? error.message : `Error: ${errorMessage(error)}`] };
  }
}

async function describeResources(mcp: McpConnections): Promise<string[]> {
  const lines: string[] = [];
  for (const entry of await mcp.listResources()) {
    if (entry.status !== "ok") {
      lines.push(unavailable(entry, "resources"));
      continue;
    }
    const { resources, templates } = entry.items;
    lines.push(`  ${entry.server}: ${count(resources.length, "resource")}`);
    for (const resource of resources) {
      const type = resource.mimeType ? `  (${resource.mimeType})` : "";
      lines.push(`    ${resource.uri}  ${resource.title ?? resource.name}${type}`);
    }
    if (templates.length > 0) {
      lines.push(`  ${entry.server}: ${count(templates.length, "URI template")} (fill in the {...} part and /read it)`);
      for (const template of templates) {
        const description = template.description ? `: ${template.description}` : "";
        lines.push(`    ${template.uriTemplate}  ${template.title ?? template.name}${description}`);
      }
    }
  }
  return lines;
}

async function describePrompts(mcp: McpConnections): Promise<string[]> {
  const lines: string[] = [];
  for (const entry of await mcp.listPrompts()) {
    if (entry.status !== "ok") {
      lines.push(unavailable(entry, "prompts"));
      continue;
    }
    if (entry.items.length === 0) {
      lines.push(`  ${entry.server}: no prompts`);
    }
    for (const { name, prompt } of entry.items) {
      const about = [prompt.title, prompt.description].filter(Boolean).join(": ");
      lines.push(`  ${name}${about ? `  ${about}` : ""}`);
      const args = prompt.arguments ?? [];
      const width = Math.max(0, ...args.map((arg) => arg.name.length + (arg.required ? 11 : 0)));
      for (const arg of args) {
        const label = arg.required ? `${arg.name} (required)` : arg.name;
        lines.push(`    ${label.padEnd(width)}  ${arg.description ?? ""}`.trimEnd());
      }
      if (args.length === 0) {
        lines.push("    (no arguments)");
      }
    }
  }
  return lines;
}

// The host decides what context the model gets: the resource text is added
// to the conversation as a user message, so the model reads it with the next
// question (and every later one, since the whole history is sent each time).
async function readIntoConversation(mcp: McpConnections, history: Message[], uri: string): Promise<string[]> {
  const { server, result } = await mcp.readResource(uri);
  const { text, skipped } = resourceText(result);
  if (text === "") {
    return [`${uri} from "${server}" has no text content to add${skipped ? ` (${skipped} binary item(s) skipped)` : ""}.`];
  }
  const mimeType = result.contents.find((item) => "text" in item)?.mimeType;
  history.push({ role: "user", content: `Context from the resource ${uri}${mimeType ? ` (${mimeType})` : ""}:\n\n${text}` });
  const { chars, approxTokens } = textSize(text);
  return [
    `Added ${uri} from "${server}" to the conversation: ~${approxTokens} tokens (${chars} chars; approximate, chars/4).`,
    ...(skipped ? [`Skipped ${skipped} binary item(s).`] : []),
    "It is sent with your next message.",
  ];
}

export function resourceText(result: ReadResourceResult): { text: string; skipped: number } {
  const texts = result.contents.flatMap((item) => ("text" in item ? [item.text] : []));
  return { text: texts.join("\n\n"), skipped: result.contents.length - texts.length };
}

async function promptTurn(mcp: McpConnections, name: string, args: Record<string, string>): Promise<CommandOutcome> {
  const { prompt, result } = await mcp.getPrompt(name, args);
  const turn = promptMessages(result);
  if (turn.length === 0) {
    return { lines: [`The prompt ${prompt.name} returned no messages.`] };
  }
  return {
    lines: [
      `Prompt ${prompt.name} from "${prompt.server}", sent as your message:`,
      ...turn.map((message) => `  ${message.role}: ${compact(String(message.content))}`),
    ],
    turn,
  };
}

// A prompt's messages in the chat format the LLM takes. Text passes through;
// an embedded resource contributes its text; other content (images, audio,
// links) is named but not forwarded, as with tool results.
export function promptMessages(result: GetPromptResult): Message[] {
  return result.messages.map(({ role, content }) => {
    let text: string;
    if (content.type === "text") {
      text = content.text;
    } else if (content.type === "resource" && "text" in content.resource) {
      text = `Resource ${content.resource.uri}:\n\n${content.resource.text}`;
    } else {
      text = `[${content.type} content]`;
    }
    return role === "assistant" ? { role, content: text } : { role: "user", content: text };
  });
}

function unavailable(entry: Exclude<Listing<unknown>, { status: "ok" }>, what: string): string {
  return entry.status === "unsupported"
    ? `  ${entry.server}: does not offer ${what}`
    : `  ${entry.server}: could not list ${what}: ${entry.message}`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

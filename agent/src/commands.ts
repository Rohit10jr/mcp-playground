// Slash commands in the chat. They are handled by the host itself and never
// sent to the model: this is how the user, not the model, reaches the MCP
// primitives that are not tools (resources and prompts).
export type Command =
  | { type: "help" }
  | { type: "exit" }
  | { type: "tools" }
  | { type: "resources" }
  | { type: "read"; uri: string }
  | { type: "prompts" }
  | { type: "prompt"; name: string; args: Record<string, string> }
  | { type: "invalid"; message: string };

export const HELP = [
  "Commands (handled here, not sent to the model):",
  "  /tools                       list the tools the model can call",
  "  /resources                   list the resources of every connected server",
  "  /read <uri>                  read a resource and add it to the conversation as context",
  "  /prompts                     list the prompts and their arguments",
  "  /prompt <name> key=value ... run a prompt as your message (quote values with spaces: topic=\"MCP resources\")",
  "  /help                        show this list",
  "  /exit                        quit (or Ctrl+D, Ctrl+C)",
];

// Returns undefined for an ordinary message, which goes to the model.
export function parseCommand(line: string): Command | undefined {
  const text = line.trim();
  if (!text.startsWith("/")) {
    return undefined;
  }
  const words = splitWords(text);
  if (typeof words === "string") {
    return { type: "invalid", message: words };
  }
  const [command, ...rest] = words;
  switch (command) {
    case "/help":
    case "/exit":
    case "/tools":
    case "/resources":
    case "/prompts":
      return rest.length === 0
        ? { type: command.slice(1) as "help" | "exit" | "tools" | "resources" | "prompts" }
        : { type: "invalid", message: `${command} takes no arguments.` };
    case "/read":
      return rest.length === 1
        ? { type: "read", uri: rest[0] }
        : { type: "invalid", message: "Usage: /read <uri>, for example /read blog://posts/<id>" };
    case "/prompt":
      return parsePrompt(rest);
    default:
      return { type: "invalid", message: `Unknown command ${command}. Type /help for the list.` };
  }
}

function parsePrompt(words: string[]): Command {
  const [name, ...pairs] = words;
  if (!name || name.includes("=")) {
    return { type: "invalid", message: "Usage: /prompt <name> key=value ..., for example /prompt draft_post topic=MCP" };
  }
  const args: Record<string, string> = {};
  for (const pair of pairs) {
    const index = pair.indexOf("=");
    if (index <= 0) {
      return { type: "invalid", message: `Expected key=value, got "${pair}".` };
    }
    const key = pair.slice(0, index);
    if (key in args) {
      return { type: "invalid", message: `"${key}" is given twice.` };
    }
    args[key] = pair.slice(index + 1);
  }
  return { type: "prompt", name, args };
}

// Splits on spaces; single or double quotes keep spaces inside a word and are
// removed, so topic="MCP resources" becomes topic=MCP resources.
export function splitWords(text: string): string[] | string {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: string | undefined;
  for (const char of text) {
    if (quote) {
      if (char === quote) {
        quote = undefined;
      } else {
        word += char;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) {
        words.push(word);
        word = "";
        inWord = false;
      }
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote) {
    return `Missing closing ${quote}.`;
  }
  if (inWord) {
    words.push(word);
  }
  return words;
}

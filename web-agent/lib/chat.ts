import { compact } from "../../agent/src/display.ts";
import { LlmError, type Llm, type Message, type UsageTotals } from "../../agent/src/llm.ts";
import {
  continueTurn,
  newConversation,
  stepsSinceUserMessage,
  unansweredCalls,
  type LoopEvent,
  type PendingCall,
  type TurnOutcome,
} from "../../agent/src/loop.ts";
import { errorMessage, type CreateTransport } from "../../agent/src/mcp.ts";
import { signApproval, verifyApproval } from "./approvals";
import type { ChatEvent, ChatMessage } from "./chat-events";
import { openConnections, storeCookies } from "./connections";
import type { ChatRequest, Decision } from "./conversation";
import { sealLogin } from "./oauth-cookies";
import type { Session } from "./session";
import type { Settings } from "./settings";

// One request of the chat: the same agent loop as the terminal
// (agent/src/loop.ts), run inside a serverless function. What is different
// from the terminal, and handled here:
// - no long-lived process: the MCP connections are opened for this request
//   and closed at its end; the conversation comes from the browser;
// - no waiting for a person: a tool call that needs confirmation pauses the
//   turn, the browser shows it, and the decision comes in the next request;
// - a time limit: no new LLM request starts once the function is close to
//   its maximum duration, and the person is told how to go on.

export type ChatDeps = {
  settings: Settings;
  session: Session;
  origin: string;
  cookies: Map<string, string>;
  llm: Llm & { usage?: UsageTotals };
  // The function's maximum duration (the route's `maxDuration`).
  timeLimitSeconds: number;
  createTransport?: CreateTransport;
  now?: () => number;
};

// Leave this much of the time limit for the last LLM request and the tool
// calls it may ask for (their own timeouts are 20 s and 15 s).
export const TIME_RESERVE_SECONDS = 25;
const MAX_TOOL_TEXT_IN_STREAM = 20_000;

// The page renders CommonMark only (react-markdown without the GFM plugin),
// so tables would show as raw pipes.
export const WEB_FORMAT_NOTE = "Format answers with short paragraphs and bullet lists; do not use Markdown tables.";

export class ChatInputError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type ChatResponse = { cookies: string[]; events: ReadableStream<Uint8Array> };

export async function startChat(body: ChatRequest, deps: ChatDeps): Promise<ChatResponse> {
  const { settings, session, origin, cookies } = deps;
  const now = deps.now ?? Date.now;
  const started = now();
  const secret = settings.sessionSecret;

  // MCP: connect to every configured server, for this request only.
  const { mcp, statuses, stores } = await openConnections(settings, cookies, origin, deps.createTransport);
  try {
    if (!mcp) {
      const reasons = statuses.map((status) =>
        status.state === "unreachable" ? `${status.name}: ${status.message}` : `${status.name}: ${status.state.replace("_", " ")}`,
      );
      throw new ChatInputError(502, `No MCP server is usable right now. ${reasons.join(". ")}`);
    }

    const [system] = newConversation(mcp.servers.map(({ config }) => config.name));
    const history: Message[] = [
      { role: "system", content: `${system.content} ${WEB_FORMAT_NOTE}` },
      ...(body.history as Message[]),
    ];
    let stepsUsed = 0;
    const decisions = new Map<string, Decision>();
    if (body.message !== undefined) {
      if (unansweredCalls(history).length > 0) {
        throw new ChatInputError(409, "Approve or decline the pending tool calls first.");
      }
      history.push({ role: "user", content: body.message });
    } else {
      for (const decision of body.decisions ?? []) {
        decisions.set(decision.id, decision);
      }
      await checkDecisions(history, decisions, deps);
      stepsUsed = stepsSinceUserMessage(history);
    }

    // Set-Cookie for logins that changed while connecting (a refresh).
    const headerCookies = await storeCookies(stores, cookies, secret, settings.production);
    const events = new ReadableStream<Uint8Array>({
      async start(controller) {
        const encoder = new TextEncoder();
        const send = (event: ChatEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        try {
          send({
            type: "servers",
            connected: mcp.servers.map(({ config }) => config.name),
            needsLogin: statuses.filter(({ state }) => state === "needs_login").map(({ name }) => name),
            unreachable: statuses.flatMap((status) => (status.state === "unreachable" ? [{ name: status.name, message: status.message }] : [])),
          });
          // Calls the model asked for in this request may pause for a
          // decision; calls from the history may only run with the
          // decision (and the approval) the browser sent.
          const fresh = new Set<string>();
          let step = stepsUsed;
          const outcome = await continueTurn(
            history,
            {
              llm: deps.llm,
              mcp,
              decide: (call) => (fresh.has(call.id) ? "pause" : decisions.get(call.id)?.approve === true),
              onEvent: (event) => {
                if (event.type === "llm_request") {
                  send({ type: "thinking", step: ++step });
                }
                if (event.type === "llm_reply") {
                  event.message.tool_calls?.forEach(({ id }) => fresh.add(id));
                  if (deps.llm.usage) {
                    send({ type: "usage", usage: { ...deps.llm.usage } });
                  }
                }
                const forBrowser = toChatEvent(event);
                if (forBrowser) {
                  send(forBrowser);
                }
              },
              shouldStop: () =>
                (now() - started) / 1000 > deps.timeLimitSeconds - TIME_RESERVE_SECONDS
                  ? `Stopped before this request's time limit (${deps.timeLimitSeconds} s). The work so far is kept: send "continue" to go on.`
                  : undefined,
            },
            stepsUsed,
          );
          await sendOutcome(outcome, send, session, secret);
        } catch (error) {
          send({ type: "error", message: error instanceof LlmError ? error.message : `Error: ${errorMessage(error)}` });
        }
        try {
          // A token refreshed after the headers were sent cannot go into a
          // Set-Cookie header any more; the page stores it through
          // /api/oauth/save.
          for (const [server, store] of stores) {
            const login = store.changed ? store.snapshot() : undefined;
            if (login) {
              send({ type: "credentials", server, login: await sealLogin(server, login, secret) });
            }
          }
          send({ type: "done", history: history.filter((message) => message.role !== "system") as ChatMessage[] });
        } finally {
          await mcp.close();
          controller.close();
        }
      },
    });
    return { cookies: headerCookies, events };
  } catch (error) {
    await mcp?.close();
    throw error;
  }
}

// Every approval must be the server's own signature for exactly that call
// in this session; otherwise the request is refused before anything runs.
// A call that needs confirmation and has no decision is declined.
async function checkDecisions(history: Message[], decisions: Map<string, Decision>, deps: ChatDeps): Promise<void> {
  const open = unansweredCalls(history);
  if (open.length === 0) {
    throw new ChatInputError(400, "There are no pending tool calls to decide.");
  }
  for (const call of open) {
    const decision = decisions.get(call.id);
    if (!decision) {
      continue;
    }
    if (decision.approve) {
      const valid = await verifyApproval(
        decision.token,
        { id: call.id, name: call.function.name, rawArguments: call.function.arguments },
        deps.session.id,
        deps.settings.sessionSecret,
      );
      if (!valid) {
        throw new ChatInputError(400, `The approval for ${call.function.name} does not match the call. Nothing was run.`);
      }
    }
  }
}

async function sendOutcome(outcome: TurnOutcome, send: (event: ChatEvent) => void, session: Session, secret: string) {
  switch (outcome.type) {
    case "answer":
      send({ type: "answer", text: outcome.text });
      return;
    case "confirm":
      send({
        type: "confirm",
        calls: await Promise.all(
          outcome.calls.map(async (call: PendingCall) => ({
            id: call.id,
            name: call.name,
            server: call.server,
            args: call.args,
            token: await signApproval(call, session.id, secret),
          })),
        ),
      });
      return;
    case "step_limit":
      send({ type: "stopped", reason: "step_limit", text: outcome.text });
      return;
    case "stopped":
      send({ type: "stopped", reason: "time_limit", text: outcome.text });
      return;
  }
}

function toChatEvent(event: LoopEvent): ChatEvent | undefined {
  switch (event.type) {
    case "tool_call":
      return { type: "tool_call", server: event.server, name: event.name, args: event.args };
    case "tool_result":
      return {
        type: "tool_result",
        server: event.server,
        name: event.name,
        summary: compact(event.text),
        text: event.text.length > MAX_TOOL_TEXT_IN_STREAM ? `${event.text.slice(0, MAX_TOOL_TEXT_IN_STREAM)}...` : event.text,
        isError: event.isError,
      };
    case "tool_declined":
      return { type: "tool_declined", server: event.server, name: event.name };
    case "tool_failed":
      return { type: "tool_failed", server: event.server, name: event.name, message: event.message };
    default:
      return undefined;
  }
}

// What the chat route streams to the browser, one JSON object per line
// (NDJSON). Shared by the server (lib/chat.ts) and the page.

export type ChatMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ConfirmCall = {
  id: string;
  name: string;
  server: string;
  args: Record<string, unknown>;
  token: string;
};

export type Usage = { requests: number; promptTokens: number; completionTokens: number; totalTokens: number };

export type ChatEvent =
  | { type: "servers"; connected: string[]; needsLogin: string[]; unreachable: { name: string; message: string }[] }
  | { type: "thinking"; step: number }
  | { type: "tool_call"; server: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; server: string; name: string; summary: string; text: string; isError: boolean }
  | { type: "tool_declined"; server: string; name: string }
  | { type: "tool_failed"; server: string | undefined; name: string; message: string }
  | { type: "usage"; usage: Usage }
  | { type: "answer"; text: string }
  | { type: "confirm"; calls: ConfirmCall[] }
  | { type: "stopped"; reason: "step_limit" | "time_limit"; text: string }
  | { type: "error"; message: string }
  // A login that changed after the response headers were sent (a token
  // refreshed mid-turn), sealed by the server; the page posts it to
  // /api/oauth/save so the cookie is updated.
  | { type: "credentials"; server: string; login: string }
  // Always last: the conversation to keep in the browser and send back.
  | { type: "done"; history: ChatMessage[] };

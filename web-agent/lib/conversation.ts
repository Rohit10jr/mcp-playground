import { z } from "zod";
import type { Message } from "../../agent/src/llm.ts";

// The conversation lives in the browser and comes with every request: the
// server keeps nothing between requests. So it is checked like any other
// input: only the shapes the chat-completions format allows, sizes capped.
// There is no system message in it: the server adds its own each time, so a
// client cannot rewrite the model's instructions.
export const MAX_MESSAGES = 200;
export const MAX_CONTENT_CHARS = 60_000;
export const MAX_TOTAL_CHARS = 300_000;
export const MAX_BODY_BYTES = 1_000_000;
export const MAX_INPUT_CHARS = 4_000;

const id = z.string().min(1).max(200);
const toolCall = z.object({
  id,
  type: z.literal("function"),
  function: z.object({ name: z.string().min(1).max(64), arguments: z.string().max(MAX_CONTENT_CHARS) }),
});

export const messageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string().max(MAX_CONTENT_CHARS) }),
  z.object({
    role: z.literal("assistant"),
    content: z
      .string()
      .max(MAX_CONTENT_CHARS)
      .nullish()
      .transform((content) => content ?? null),
    tool_calls: z.array(toolCall).min(1).max(32).optional(),
  }),
  z.object({ role: z.literal("tool"), tool_call_id: id, content: z.string().max(MAX_CONTENT_CHARS) }),
]);

export const decisionSchema = z.object({
  id,
  approve: z.boolean(),
  // The server-signed approval for exactly this call (see approvals.ts).
  token: z.string().max(2_000).optional(),
});

export const chatRequestSchema = z
  .object({
    history: z.array(messageSchema).max(MAX_MESSAGES),
    // A new message from the person, or decisions on the pending tool calls.
    message: z.string().trim().min(1).max(MAX_INPUT_CHARS).optional(),
    decisions: z.array(decisionSchema).min(1).max(32).optional(),
  })
  .refine((body) => (body.message === undefined) !== (body.decisions === undefined), {
    message: "Send either a message or decisions, not both.",
  })
  .refine((body) => conversationChars(body.history as Message[]) <= MAX_TOTAL_CHARS, {
    message: `The conversation is too long (more than ${MAX_TOTAL_CHARS} characters). Start a new chat.`,
  });

export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type Decision = z.infer<typeof decisionSchema>;

export function conversationChars(history: Message[]): number {
  let total = 0;
  for (const message of history) {
    total += message.content?.length ?? 0;
    if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) {
        total += call.function.arguments.length + call.function.name.length;
      }
    }
  }
  return total;
}

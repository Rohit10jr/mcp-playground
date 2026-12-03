import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const draftPostArgs = z.object({
  topic: z.string().min(1).describe("What the post should be about"),
  tone: z.string().optional().describe("How it should sound, for example friendly, formal or playful"),
});

export function draftPostText(topic: string, tone?: string): string {
  return [
    `Draft a blog post about: ${topic}`,
    tone ? `Write it in a ${tone} tone.` : "",
    "Give it a short, specific title, write the content in Markdown (a few short paragraphs) and choose up to three tags.",
    "Then save it with the create_post tool, and reply with the new post's title and id.",
  ]
    .filter(Boolean)
    .join("\n");
}

// A prompt is a message template the *user* picks, typically as a slash
// command or menu entry in the client; neither the model nor the application
// decides to use it. `prompts/list` advertises the name and the arguments
// (derived from argsSchema, with the `.describe()` texts), `prompts/get`
// validates the arguments and returns the filled-in messages, which the
// client then sends to the model as the user's turn. Missing or invalid
// arguments are rejected as a -32602 protocol error before this callback runs.
export function registerPostPrompts(server: McpServer): void {
  server.registerPrompt(
    "draft_post",
    {
      title: "Draft a blog post",
      description: "Ask the model to write a blog post on a topic, in an optional tone, and save it with create_post.",
      argsSchema: draftPostArgs,
    },
    ({ topic, tone }) => ({
      messages: [{ role: "user", content: { type: "text", text: draftPostText(topic, tone) } }],
    }),
  );
}

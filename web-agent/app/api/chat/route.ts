import { handleChat } from "@/lib/chat-route";

// Node.js, not Edge: the MCP SDK, the Groq SDK and node:crypto need it.
export const runtime = "nodejs";
// The longest one chat request may run, in seconds. 60 fits Vercel's Hobby
// plan; raise it to your plan's limit if you need longer turns. The loop
// stops starting new LLM requests 25 s before this and says so.
export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  return handleChat(request, { timeLimitSeconds: maxDuration });
}

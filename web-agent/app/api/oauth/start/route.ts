import { z } from "zod";
import { readJson } from "@/lib/body";
import { requestCookies } from "@/lib/cookies";
import { guard, jsonError } from "@/lib/guard";
import { startLogin } from "@/lib/oauth-flow";

export const runtime = "nodejs";

const schema = z.object({ server: z.string().regex(/^[a-z0-9_-]{1,40}$/) });

// "Connect": starts the OAuth login to one MCP server and answers with the
// authorization URL; the page then sends the browser there.
export async function POST(request: Request): Promise<Response> {
  const context = await guard(request, { csrf: true });
  if (context instanceof Response) {
    return context;
  }
  const body = await readJson(request, schema, 1024);
  if (typeof body === "string") {
    return jsonError(400, body);
  }
  const result = await startLogin(context.settings, body.server, requestCookies(request), context.origin);
  if (result.type === "error") {
    return jsonError(result.status, result.message);
  }
  const headers = new Headers({ "cache-control": "no-store" });
  result.cookies.forEach((cookie) => headers.append("set-cookie", cookie));
  return Response.json(result.type === "redirect" ? { url: result.url } : { connected: true }, { headers });
}

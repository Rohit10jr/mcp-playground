import { z } from "zod";
import { readJson } from "@/lib/body";
import { requestCookies } from "@/lib/cookies";
import { guard, jsonError } from "@/lib/guard";
import { disconnect } from "@/lib/oauth-flow";

export const runtime = "nodejs";

const schema = z.object({ server: z.string().regex(/^[a-z0-9_-]{1,40}$/) });

export async function POST(request: Request): Promise<Response> {
  const context = await guard(request, { csrf: true });
  if (context instanceof Response) {
    return context;
  }
  const body = await readJson(request, schema, 1024);
  if (typeof body === "string") {
    return jsonError(400, body);
  }
  const cookies = disconnect(context.settings, body.server, requestCookies(request));
  if (!cookies) {
    return jsonError(404, `"${body.server}" is not a configured MCP server.`);
  }
  const headers = new Headers({ "cache-control": "no-store" });
  cookies.forEach((cookie) => headers.append("set-cookie", cookie));
  return Response.json({ disconnected: body.server }, { headers });
}

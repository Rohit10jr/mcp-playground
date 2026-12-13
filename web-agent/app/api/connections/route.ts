import { requestCookies } from "@/lib/cookies";
import { openConnections, storeCookies } from "@/lib/connections";
import { guard } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The Connections panel: each server's state, found by connecting to it
// now (connected / needs login / unreachable / not configured). A refresh
// of an expired access token can happen here, so the login cookie may be
// written back.
export async function GET(request: Request): Promise<Response> {
  const context = await guard(request, { csrf: false });
  if (context instanceof Response) {
    return context;
  }
  const { settings, origin } = context;
  const cookies = requestCookies(request);
  const { mcp, statuses, stores } = await openConnections(settings, cookies, origin);
  await mcp?.close();
  const headers = new Headers({ "cache-control": "no-store" });
  for (const cookie of await storeCookies(stores, cookies, settings.sessionSecret, settings.production)) {
    headers.append("set-cookie", cookie);
  }
  return Response.json({ servers: statuses, model: settings.model, groqConfigured: settings.groqApiKey !== undefined }, { headers });
}

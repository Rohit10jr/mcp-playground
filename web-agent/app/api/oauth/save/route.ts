import { z } from "zod";
import { readJson } from "@/lib/body";
import { requestCookies } from "@/lib/cookies";
import { guard, jsonError } from "@/lib/guard";
import { unsealLogin, writeLogin } from "@/lib/oauth-cookies";

export const runtime = "nodejs";

const schema = z.object({ server: z.string().regex(/^[a-z0-9_-]{1,40}$/), login: z.string().max(30_000) });

// A streamed chat answer has already sent its headers when a server's
// access token expires in the middle of the turn and the SDK refreshes it.
// The stream then hands the new login to the page as a sealed (encrypted)
// value, and the page posts it here to store it in the cookie. The page
// cannot read or change the value; anything not sealed by this server for
// this server's URL is refused.
export async function POST(request: Request): Promise<Response> {
  const context = await guard(request, { csrf: true });
  if (context instanceof Response) {
    return context;
  }
  const body = await readJson(request, schema, 32_000);
  if (typeof body === "string") {
    return jsonError(400, body);
  }
  const { settings } = context;
  const config = settings.servers.find(({ name }) => name === body.server);
  const login = config && (await unsealLogin(body.login, config.name, config.url, settings.sessionSecret));
  if (!config || !login) {
    return jsonError(400, "This is not a login for a configured server.");
  }
  const headers = new Headers({ "cache-control": "no-store" });
  for (const cookie of await writeLogin(requestCookies(request), config.name, login, settings.sessionSecret, settings.production)) {
    headers.append("set-cookie", cookie);
  }
  return Response.json({ saved: config.name }, { headers });
}

import { requestCookies } from "@/lib/cookies";
import { notConfigured } from "@/lib/guard";
import { finishCallback } from "@/lib/oauth-flow";
import { appOrigin } from "@/lib/origin";
import { sessionFromRequest } from "@/lib/session";
import { readSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The redirect URI: the authorization server sends the browser here with
// `code`, `state` and `iss` (or `error`). It is a top-level GET navigation
// from another site, so SameSite=Lax cookies (the session and the pending
// login) are sent with it. The result goes back to the chat page.
export async function GET(request: Request): Promise<Response> {
  const result = readSettings();
  if (!result.ok) {
    return notConfigured(result.problems);
  }
  const { settings } = result;
  if (!(await sessionFromRequest(request, settings.sessionSecret))) {
    return redirect("/login", []);
  }
  const origin = appOrigin(request, settings.appOrigin);
  const outcome = await finishCallback(settings, new URL(request.url).searchParams, requestCookies(request), origin);
  const query = new URLSearchParams({ connection: outcome.outcome, message: outcome.message });
  if (outcome.server) {
    query.set("server", outcome.server);
  }
  return redirect(`/?${query}`, outcome.cookies);
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  cookies.forEach((cookie) => headers.append("set-cookie", cookie));
  return new Response(null, { status: 303, headers });
}

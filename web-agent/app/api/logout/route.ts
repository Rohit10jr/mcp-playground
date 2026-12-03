import { jsonError, notConfigured } from "@/lib/guard";
import { appOrigin, isSameOrigin } from "@/lib/origin";
import { clearSessionCookie } from "@/lib/session";
import { readSettings } from "@/lib/settings";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const result = readSettings();
  if (!result.ok) {
    return notConfigured(result.problems);
  }
  const { settings } = result;
  if (!isSameOrigin(request, appOrigin(request, settings.appOrigin))) {
    return jsonError(403, "This request did not come from the web agent's own page.");
  }
  const headers = new Headers({ location: "/login", "cache-control": "no-store" });
  headers.append("set-cookie", clearSessionCookie(settings.production));
  return new Response(null, { status: 303, headers });
}

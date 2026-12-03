import { appOrigin, isSameOrigin } from "./origin";
import { sessionFromRequest, type Session } from "./session";
import { readSettings, type Settings } from "./settings";

export type Context = { settings: Settings; session: Session; origin: string };

export function jsonError(status: number, error: string, headers: HeadersInit = {}): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store", ...headers } });
}

export function notConfigured(problems: string[]): Response {
  return jsonError(503, `The web agent is not set up: ${problems.join(" ")} See web-agent/README.md.`);
}

// Runs before every API route: refuses everything while the app is not set
// up (no password or session secret: it never runs open), without a valid
// session cookie, and, for routes that change something, when the request
// does not come from the app's own pages (CSRF).
export async function guard(request: Request, { csrf }: { csrf: boolean }): Promise<Context | Response> {
  const result = readSettings();
  if (!result.ok) {
    return notConfigured(result.problems);
  }
  const settings = result.settings;
  const origin = appOrigin(request, settings.appOrigin);
  if (csrf && !isSameOrigin(request, origin)) {
    return jsonError(403, "This request did not come from the web agent's own page.");
  }
  const session = await sessionFromRequest(request, settings.sessionSecret);
  if (!session) {
    return jsonError(401, "Log in first.");
  }
  return { settings, session, origin };
}

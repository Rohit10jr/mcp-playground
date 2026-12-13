import { jsonError, notConfigured } from "@/lib/guard";
import { appOrigin, isSameOrigin } from "@/lib/origin";
import { clientKey, LoginLimiter } from "@/lib/rate-limit";
import { createSessionToken, passwordMatches, sessionCookie } from "@/lib/session";
import { readSettings } from "@/lib/settings";

export const runtime = "nodejs";

const limiter = new LoginLimiter();

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store", ...headers } });
}

// The login form posts here. A wrong password and a blocked client both go
// back to the form with a reason; the right password gets a session cookie.
export async function POST(request: Request): Promise<Response> {
  const result = readSettings();
  if (!result.ok) {
    return notConfigured(result.problems);
  }
  const { settings } = result;
  if (!isSameOrigin(request, appOrigin(request, settings.appOrigin))) {
    return jsonError(403, "This request did not come from the web agent's own page.");
  }

  const key = clientKey(request);
  const wait = limiter.retryAfter(key);
  if (wait > 0) {
    return redirect(`/login?error=limited&retry=${wait}`, { "retry-after": String(wait) });
  }

  const form = await request.formData().catch(() => undefined);
  const password = form?.get("password");
  if (typeof password !== "string" || !passwordMatches(password, settings.password)) {
    limiter.recordFailure(key);
    return redirect("/login?error=wrong");
  }

  limiter.reset(key);
  const token = await createSessionToken(settings.sessionSecret);
  return redirect("/", { "set-cookie": sessionCookie(token, settings.production) });
}

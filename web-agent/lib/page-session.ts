import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionToken, type Session } from "./session";
import type { Settings } from "./settings";

// The session for a server-rendered page (route handlers use guard()).
export async function pageSession(settings: Settings): Promise<Session | undefined> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return verifySessionToken(token, settings.sessionSecret);
}

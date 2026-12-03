import { createHash } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import type { PendingCall } from "../../agent/src/loop.ts";
import { deriveKey } from "./keys";

// Approvals for tool calls that need confirmation. The conversation comes
// from the browser, so the server cannot trust that a call in it is the one
// the person saw. When the turn pauses, the server signs each pending call:
// its id, its tool name and a hash of its arguments exactly as the model
// wrote them, for this session, for 15 minutes. The browser sends the token
// back with "Approve"; a token that does not match the call in the history
// (other arguments, another tool, another call, another session) is
// refused and nothing runs.
export const APPROVAL_TTL_SECONDS = 15 * 60;
const AUDIENCE = "web-agent-approval";

export function argumentsHash(rawArguments: string): string {
  return createHash("sha256").update(rawArguments).digest("base64url");
}

export async function signApproval(call: PendingCall, sessionId: string, secret: string): Promise<string> {
  return new SignJWT({ cid: call.id, tool: call.name, args: argumentsHash(call.rawArguments) })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(AUDIENCE)
    .setSubject(sessionId)
    .setIssuedAt()
    .setExpirationTime(`${APPROVAL_TTL_SECONDS}s`)
    .sign(deriveKey(secret, "approval"));
}

export async function verifyApproval(
  token: string | undefined,
  call: { id: string; name: string; rawArguments: string },
  sessionId: string,
  secret: string,
): Promise<boolean> {
  if (!token) {
    return false;
  }
  try {
    const { payload } = await jwtVerify(token, deriveKey(secret, "approval"), {
      audience: AUDIENCE,
      subject: sessionId,
      algorithms: ["HS256"],
    });
    return payload.cid === call.id && payload.tool === call.name && payload.args === argumentsHash(call.rawArguments);
  } catch {
    return false;
  }
}

import { hkdfSync } from "node:crypto";

// One SESSION_SECRET, separate keys: the session cookie, the approval tokens
// and the encrypted OAuth cookies each get their own key, derived with HKDF,
// so a value made for one purpose can never be accepted for another.
export type KeyPurpose = "session" | "approval" | "oauth-cookie";

export function deriveKey(secret: string, purpose: KeyPurpose): Uint8Array {
  return new Uint8Array(hkdfSync("sha256", secret, "mcp-playground web-agent", purpose, 32));
}

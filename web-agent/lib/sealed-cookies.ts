import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose";
import { clearCookie, serializeCookie, type CookieOptions } from "./cookies";
import { deriveKey } from "./keys";

// Encrypted cookies: the value is a JWE (direct encryption with A256GCM)
// under a key derived from SESSION_SECRET. The browser stores it but cannot
// read or change it; the server reads it back on the next request. This is
// how the web agent keeps OAuth state without a database.
export async function seal(payload: JWTPayload, secret: string, ttlSeconds: number): Promise<string> {
  return new EncryptJWT(payload)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .encrypt(deriveKey(secret, "oauth-cookie"));
}

export async function unseal(value: string | undefined, secret: string): Promise<JWTPayload | undefined> {
  if (!value) {
    return undefined;
  }
  try {
    const { payload } = await jwtDecrypt(value, deriveKey(secret, "oauth-cookie"), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    return payload;
  } catch {
    return undefined;
  }
}

// Browsers keep at most about 4096 bytes per cookie (name, value and
// attributes together). A login with its tokens, or a pending login with
// the authorization server's metadata, can be larger, so the value is split
// over `<name>.0`, `<name>.1`, ... and joined again on reading.
export const CHUNK_SIZE = 3800;
export const MAX_CHUNKS = 6;

export class CookieTooLargeError extends Error {}

export function chunkNames(name: string, cookies: Map<string, string>): string[] {
  return [...cookies.keys()].filter((key) => key.startsWith(`${name}.`) && /^\d+$/.test(key.slice(name.length + 1)));
}

export function readChunked(name: string, cookies: Map<string, string>): string | undefined {
  const parts: string[] = [];
  for (let index = 0; cookies.has(`${name}.${index}`); index++) {
    parts.push(cookies.get(`${name}.${index}`)!);
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

// Set-Cookie headers for `value`, plus ones that delete chunks left over
// from a longer earlier value.
export function writeChunked(name: string, value: string, existing: Map<string, string>, options: CookieOptions): string[] {
  const count = Math.ceil(value.length / CHUNK_SIZE);
  if (count > MAX_CHUNKS) {
    throw new CookieTooLargeError(`${name} would need ${count} cookies of ${CHUNK_SIZE} bytes; the limit is ${MAX_CHUNKS}.`);
  }
  const headers: string[] = [];
  for (let index = 0; index < count; index++) {
    headers.push(serializeCookie(`${name}.${index}`, value.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE), options));
  }
  for (const stale of chunkNames(name, existing)) {
    if (Number(stale.slice(name.length + 1)) >= count) {
      headers.push(clearCookie(stale, options));
    }
  }
  return headers;
}

export function clearChunked(name: string, existing: Map<string, string>, options: CookieOptions): string[] {
  return chunkNames(name, existing).map((chunk) => clearCookie(chunk, options));
}

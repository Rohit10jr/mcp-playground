import type { z } from "zod";

// Reads a JSON body of at most `maxBytes` and checks it against `schema`.
export async function readJson<T>(request: Request, schema: z.ZodType<T>, maxBytes: number): Promise<T | string> {
  const text = await request.text().catch(() => "");
  if (Buffer.byteLength(text) > maxBytes) {
    return `The request is too large (more than ${maxBytes} bytes).`;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "The request body is not valid JSON.";
  }
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? ` (at ${issue.path.join(".")})` : "";
  return `The request is not valid: ${issue?.message ?? "unknown problem"}${where}`;
}

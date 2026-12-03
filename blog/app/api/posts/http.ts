import { PostNotFoundError, PostValidationError } from "@/lib/posts";
import { StorageNotConfiguredError } from "@/lib/storage";

export class InvalidJsonError extends Error {}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new InvalidJsonError("Request body must be valid JSON");
  }
}

export function errorResponse(error: unknown): Response {
  if (error instanceof PostValidationError || error instanceof InvalidJsonError) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof PostNotFoundError) {
    return Response.json({ error: error.message }, { status: 404 });
  }
  if (error instanceof StorageNotConfiguredError) {
    return Response.json({ error: error.message }, { status: 500 });
  }
  throw error;
}

import { z } from "zod";

export const TITLE_MAX_LENGTH = 200;

const title = z
  .string()
  .trim()
  .min(1, "Title must not be empty")
  .max(TITLE_MAX_LENGTH, `Title must be at most ${TITLE_MAX_LENGTH} characters`)
  .describe(`Post title, 1 to ${TITLE_MAX_LENGTH} characters`);

const content = z.string().describe("Post body in Markdown");

const tags = z
  .array(z.string().trim().min(1, "Tags must not be empty strings"))
  .describe('Tags for the post, for example ["mcp", "intro"]');

export const createPostSchema = z.strictObject({
  title,
  content,
  tags: tags.default([]),
});

export const updatePostSchema = z
  .strictObject({
    title: title.optional(),
    content: content.optional(),
    tags: tags.optional(),
  })
  .refine(
    (input) => input.title !== undefined || input.content !== undefined || input.tags !== undefined,
    "Provide at least one of title, content or tags",
  );

export type CreatePostInput = z.input<typeof createPostSchema>;
export type UpdatePostInput = z.input<typeof updatePostSchema>;

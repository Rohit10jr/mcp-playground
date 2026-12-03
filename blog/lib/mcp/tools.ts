import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  PostNotFoundError,
  PostValidationError,
  createPost,
  createPostSchema,
  deletePost,
  getPost,
  listPosts,
  searchPosts,
  updatePost,
  updatePostSchema,
  type Post,
} from "@/lib/posts";
import type { PostStore } from "@/lib/storage";

const id = z.string().describe("The post's id, as returned by list_posts, search_posts or create_post");

// Tool input schemas. The SDK turns each one into the JSON Schema that clients
// receive in tools/list (`.describe()` texts become property descriptions, the
// model's only documentation for an argument) and checks arguments against it
// before a handler runs. The post fields reuse the core schemas; the core still
// does the final validation, e.g. update_post's "at least one field" rule,
// which a JSON Schema cannot express.
const searchPostsInput = z.strictObject({
  query: z.string().describe("Text to look for in post titles, content and tags (case-insensitive)"),
});
const postIdInput = z.strictObject({ id });
const updatePostInput = z.strictObject({ id, ...updatePostSchema.shape });

type PostSummary = Pick<Post, "id" | "title" | "tags" | "createdAt" | "updatedAt">;

function toSummary({ id, title, tags, createdAt, updatedAt }: Post): PostSummary {
  return { id, title, tags, createdAt, updatedAt };
}

function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

// Runs a tool body and turns expected blog errors into a *tool error result*:
// a normal, successful JSON-RPC response whose result has `isError: true`. The
// model reads that text and can recover (fix its input, use another id). A
// *protocol error* is different: a JSON-RPC error response (`error` instead of
// `result`, e.g. -32602 for unknown params) that the client application
// handles and the model usually never sees. Anything unexpected is rethrown,
// never swallowed: the SDK converts a thrown error into an `isError` result
// carrying its message, and we log it so it shows up in the server output.
async function run(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return jsonResult(await action());
  } catch (error) {
    if (error instanceof PostNotFoundError || error instanceof PostValidationError) {
      return { content: [{ type: "text", text: error.message }], isError: true };
    }
    console.error("Unexpected error in MCP tool:", error);
    throw error;
  }
}

// Annotations are hints for the client (for example: run a read-only tool
// without asking, ask the user before a destructive one). They never change
// how the server runs a tool. `openWorldHint: false` on every tool: they only
// touch this blog's own posts, not an open world such as the web.
// `destructiveHint` and `idempotentHint` only mean something when
// `readOnlyHint` is false, so the read-only tools leave them out.
export function registerPostTools(server: McpServer, store: PostStore): void {
  server.registerTool(
    "list_posts",
    {
      title: "List posts",
      description:
        "List every blog post, newest first. Returns summaries only (id, title, tags, createdAt, updatedAt), " +
        "not the content; call get_post with an id to read a post's content.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(async () => (await listPosts(store)).map(toSummary)),
  );

  server.registerTool(
    "search_posts",
    {
      title: "Search posts",
      description:
        "Find blog posts whose title, content or tags contain the query (case-insensitive), newest first. " +
        "Returns summaries only (id, title, tags, createdAt, updatedAt); call get_post to read the content.",
      inputSchema: searchPostsInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ query }) => run(async () => (await searchPosts(store, query)).map(toSummary)),
  );

  server.registerTool(
    "get_post",
    {
      title: "Get post",
      description:
        "Get one blog post by id, including its full Markdown content. " +
        "Use list_posts or search_posts first to find the id.",
      inputSchema: postIdInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ id }) => run(() => getPost(store, id)),
  );

  server.registerTool(
    "create_post",
    {
      title: "Create post",
      description:
        "Create a new blog post. Content is Markdown; tags are optional. " +
        "Returns the full created post, including its new id.",
      inputSchema: createPostSchema,
      // Additive: it only adds a post. Not idempotent: calling it twice with
      // the same arguments creates two posts.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => run(() => createPost(store, input)),
  );

  server.registerTool(
    "update_post",
    {
      title: "Update post",
      description:
        "Change the title, content and/or tags of an existing blog post. Give the id and at least one field; " +
        "fields you leave out stay as they are, and tags replace the old list. Returns the full updated post.",
      inputSchema: updatePostInput,
      // Destructive: the spec calls a tool non-destructive only if it makes
      // "only additive updates". Updating overwrites the old title, content or
      // tags, and the old values are gone. Idempotent: repeating the same
      // update leaves the post with the same fields (only updatedAt moves on).
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ id, ...changes }) => run(() => updatePost(store, id, changes)),
  );

  server.registerTool(
    "delete_post",
    {
      title: "Delete post",
      description:
        "Permanently delete a blog post by id. This cannot be undone. Returns a confirmation with the deleted id.",
      inputSchema: postIdInput,
      // Idempotent: deleting the same id again changes nothing more (the second
      // call just reports that the post was not found).
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ id }) =>
      run(async () => {
        await deletePost(store, id);
        return { deleted: true, id };
      }),
  );
}

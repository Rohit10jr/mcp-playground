import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { PostNotFoundError, getPost, listPosts, type Post } from "@/lib/posts";
import type { PostStore } from "@/lib/storage";

const MIME_TYPE = "text/markdown";

export function postUri(id: string): string {
  return `blog://posts/${id}`;
}

export function postToMarkdown(post: Post): string {
  const tags = post.tags.length > 0 ? post.tags.join(", ") : "none";
  return [
    `# ${post.title}`,
    "",
    `Tags: ${tags} | Created: ${post.createdAt} | Updated: ${post.updatedAt}`,
    "",
    post.content,
  ].join("\n");
}

function describePost(post: Post): string {
  const tags = post.tags.length > 0 ? `, tagged ${post.tags.join(", ")}` : "";
  return `Blog post from ${post.createdAt.slice(0, 10)}${tags}`;
}

// A resource is read-only data the *application* (the host) chooses to show
// or attach as context; the model does not pick it the way it picks a tool.
// One URI template covers every post: `resources/templates/list` advertises
// the pattern `blog://posts/{id}`, and the template's `list` callback makes
// each existing post appear in `resources/list` with its concrete URI, so a
// client can offer them in a picker. The SDK fills each listed resource's
// missing fields from the template's metadata, so each post sets its own
// title (otherwise every entry would be titled "Blog post").
export function registerPostResources(server: McpServer, store: PostStore): void {
  server.registerResource(
    "post",
    new ResourceTemplate("blog://posts/{id}", {
      list: async () => ({
        resources: (await listPosts(store)).map((post) => ({
          uri: postUri(post.id),
          name: post.title,
          title: post.title,
          description: describePost(post),
          mimeType: MIME_TYPE,
        })),
      }),
    }),
    {
      title: "Blog post",
      description: "One blog post as Markdown: the title as a heading, a metadata line, then the content.",
      mimeType: MIME_TYPE,
    },
    async (uri, { id }) => {
      try {
        const post = await getPost(store, String(id));
        return { contents: [{ uri: uri.href, mimeType: MIME_TYPE, text: postToMarkdown(post) }] };
      } catch (error) {
        // resources/read has no `isError` result like a tool: a missing
        // resource is a protocol error for the client application. The SDK
        // sends ResourceNotFoundError as JSON-RPC code -32602 (Invalid
        // Params) with `data: { uri }`, which the 2026-07-28 spec requires
        // (earlier revisions used -32002).
        if (error instanceof PostNotFoundError) {
          throw new ResourceNotFoundError(uri.href, error.message);
        }
        throw error;
      }
    },
  );
}

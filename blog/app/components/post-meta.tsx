import type { Post } from "@/lib/posts";

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export function PostMeta({ post }: { post: Post }) {
  return (
    <div className="post-meta">
      <time dateTime={post.createdAt}>{dateFormat.format(new Date(post.createdAt))}</time>
      {post.tags.length > 0 && (
        <ul className="tags">
          {post.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

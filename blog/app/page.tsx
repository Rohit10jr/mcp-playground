import Link from "next/link";
import { connection } from "next/server";
import { listPosts } from "@/lib/posts";
import { getStore } from "@/lib/storage";
import { PostMeta } from "./components/post-meta";

export default async function HomePage() {
  await connection();
  const posts = await listPosts(getStore());

  return (
    <>
      <h1>Posts</h1>
      {posts.length === 0 ? (
        <p className="empty">No posts yet. Create one through the API and it will show up here.</p>
      ) : (
        <ul className="post-list">
          {posts.map((post) => (
            <li key={post.id}>
              <h2>
                <Link href={`/posts/${post.id}`}>{post.title}</Link>
              </h2>
              <PostMeta post={post} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Markdown from "react-markdown";
import { PostNotFoundError, getPost, type Post } from "@/lib/posts";
import { getStore } from "@/lib/storage";
import { PostMeta } from "../../components/post-meta";

type Props = { params: Promise<{ id: string }> };

async function loadPost(id: string): Promise<Post> {
  try {
    return await getPost(getStore(), id);
  } catch (error) {
    if (error instanceof PostNotFoundError) {
      notFound();
    }
    throw error;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const post = await loadPost(id);
  return { title: post.title };
}

export default async function PostPage({ params }: Props) {
  const { id } = await params;
  const post = await loadPost(id);

  return (
    <article>
      <h1>{post.title}</h1>
      <PostMeta post={post} />
      <div className="post-content">
        <Markdown>{post.content}</Markdown>
      </div>
    </article>
  );
}

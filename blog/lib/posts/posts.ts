import { z } from "zod";
import type { PostStore } from "@/lib/storage/types";
import { PostNotFoundError, PostValidationError } from "./errors";
import { createPostSchema, updatePostSchema } from "./schemas";
import type { Post } from "./types";

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new PostValidationError(z.prettifyError(result.error));
  }
  return result.data;
}

function newestFirst(posts: Post[]): Post[] {
  return [...posts].reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function listPosts(store: PostStore): Promise<Post[]> {
  return newestFirst(await store.readAll());
}

export async function getPost(store: PostStore, id: string): Promise<Post> {
  const post = (await store.readAll()).find((p) => p.id === id);
  if (!post) {
    throw new PostNotFoundError(id);
  }
  return post;
}

export async function searchPosts(store: PostStore, query: string): Promise<Post[]> {
  const term = query.trim().toLowerCase();
  const posts = await listPosts(store);
  if (!term) {
    return posts;
  }
  return posts.filter(
    (post) =>
      post.title.toLowerCase().includes(term) ||
      post.content.toLowerCase().includes(term) ||
      post.tags.some((tag) => tag.toLowerCase().includes(term)),
  );
}

export async function createPost(store: PostStore, input: unknown): Promise<Post> {
  const data = parse(createPostSchema, input);
  const now = new Date().toISOString();
  const post: Post = {
    id: crypto.randomUUID(),
    title: data.title,
    content: data.content,
    tags: data.tags,
    createdAt: now,
    updatedAt: now,
  };
  const posts = await store.readAll();
  await store.writeAll([...posts, post]);
  return post;
}

export async function updatePost(store: PostStore, id: string, input: unknown): Promise<Post> {
  const changes = parse(updatePostSchema, input);
  const posts = await store.readAll();
  const index = posts.findIndex((p) => p.id === id);
  if (index === -1) {
    throw new PostNotFoundError(id);
  }
  const updated: Post = {
    ...posts[index],
    ...(changes.title !== undefined && { title: changes.title }),
    ...(changes.content !== undefined && { content: changes.content }),
    ...(changes.tags !== undefined && { tags: changes.tags }),
    updatedAt: new Date().toISOString(),
  };
  await store.writeAll(posts.map((p, i) => (i === index ? updated : p)));
  return updated;
}

export async function deletePost(store: PostStore, id: string): Promise<void> {
  const posts = await store.readAll();
  const remaining = posts.filter((p) => p.id !== id);
  if (remaining.length === posts.length) {
    throw new PostNotFoundError(id);
  }
  await store.writeAll(remaining);
}

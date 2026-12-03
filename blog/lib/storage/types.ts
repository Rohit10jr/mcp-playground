import type { Post } from "@/lib/posts/types";

// A Vercel Blob implementation will be added behind this interface later.
export interface PostStore {
  readAll(): Promise<Post[]>;
  writeAll(posts: Post[]): Promise<void>;
}

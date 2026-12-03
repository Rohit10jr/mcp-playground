import type { Post } from "@/lib/posts/types";

// Where the posts live: FileStore (local file), BlobStore (Vercel Blob) or
// MemoryStore (tests). getStore() in index.ts picks one.
export interface PostStore {
  readAll(): Promise<Post[]>;
  writeAll(posts: Post[]): Promise<void>;
}

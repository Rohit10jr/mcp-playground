import type { Post } from "@/lib/posts/types";
import type { PostStore } from "./types";

export class MemoryStore implements PostStore {
  private posts: Post[];

  constructor(initial: Post[] = []) {
    this.posts = structuredClone(initial);
  }

  async readAll(): Promise<Post[]> {
    return structuredClone(this.posts);
  }

  async writeAll(posts: Post[]): Promise<void> {
    this.posts = structuredClone(posts);
  }
}

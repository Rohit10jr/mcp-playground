import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Post } from "@/lib/posts/types";
import type { PostStore } from "./types";

export const DEFAULT_POSTS_FILE = path.join(process.cwd(), "data", "posts.json");

export class FileStore implements PostStore {
  constructor(private readonly filePath: string = DEFAULT_POSTS_FILE) {}

  async readAll(): Promise<Post[]> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
    return JSON.parse(raw) as Post[];
  }

  async writeAll(posts: Post[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(posts, null, 2) + "\n", "utf8");
  }
}

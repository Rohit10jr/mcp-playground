import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Post } from "@/lib/posts/types";
import { FileStore } from "@/lib/storage";

const post: Post = {
  id: "8a6e0804-2bd0-4672-b79d-d97027f9071a",
  title: "Hello",
  content: "# Hi",
  tags: ["intro"],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("FileStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "blog-store-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns an empty list when the file does not exist", async () => {
    const store = new FileStore(path.join(dir, "posts.json"));
    expect(await store.readAll()).toEqual([]);
  });

  it("writes posts and reads them back, creating the directory", async () => {
    const file = path.join(dir, "nested", "posts.json");
    const store = new FileStore(file);

    await store.writeAll([post]);

    expect(await store.readAll()).toEqual([post]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual([post]);
  });
});

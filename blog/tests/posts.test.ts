import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PostNotFoundError,
  PostValidationError,
  TITLE_MAX_LENGTH,
  createPost,
  deletePost,
  getPost,
  listPosts,
  searchPosts,
  updatePost,
} from "@/lib/posts";
import { MemoryStore } from "@/lib/storage";

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe("posts core", () => {
  let store: MemoryStore;

  beforeEach(() => {
    store = new MemoryStore();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("createPost", () => {
    it("creates a post with an id, timestamps and default tags", async () => {
      const post = await createPost(store, { title: "Hello", content: "# Hi" });

      expect(post.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(post).toMatchObject({
        title: "Hello",
        content: "# Hi",
        tags: [],
        createdAt: "2026-01-01T10:00:00.000Z",
        updatedAt: "2026-01-01T10:00:00.000Z",
      });
      expect(await store.readAll()).toEqual([post]);
    });

    it("trims the title and tags", async () => {
      const post = await createPost(store, { title: "  Hello  ", content: "", tags: [" mcp "] });

      expect(post.title).toBe("Hello");
      expect(post.tags).toEqual(["mcp"]);
    });

    it.each([
      ["missing title", { content: "x" }],
      ["empty title", { title: "   ", content: "x" }],
      ["title too long", { title: "a".repeat(TITLE_MAX_LENGTH + 1), content: "x" }],
      ["missing content", { title: "Hello" }],
      ["non-string content", { title: "Hello", content: 42 }],
      ["empty tag", { title: "Hello", content: "x", tags: ["ok", ""] }],
      ["tags not an array", { title: "Hello", content: "x", tags: "mcp" }],
      ["unknown field", { title: "Hello", content: "x", body: "y" }],
      ["not an object", "hello"],
    ])("rejects %s", async (_name, input) => {
      await expect(createPost(store, input)).rejects.toBeInstanceOf(PostValidationError);
      expect(await store.readAll()).toEqual([]);
    });
  });

  describe("getPost", () => {
    it("returns the post with the given id", async () => {
      const post = await createPost(store, { title: "Hello", content: "x" });

      expect(await getPost(store, post.id)).toEqual(post);
    });

    it("throws PostNotFoundError for an unknown id", async () => {
      await expect(getPost(store, MISSING_ID)).rejects.toBeInstanceOf(PostNotFoundError);
    });
  });

  describe("listPosts", () => {
    it("returns an empty list when there are no posts", async () => {
      expect(await listPosts(store)).toEqual([]);
    });

    it("returns posts newest first", async () => {
      const first = await createPost(store, { title: "First", content: "" });
      vi.setSystemTime(new Date("2026-01-02T10:00:00.000Z"));
      const second = await createPost(store, { title: "Second", content: "" });
      vi.setSystemTime(new Date("2026-01-03T10:00:00.000Z"));
      const third = await createPost(store, { title: "Third", content: "" });

      expect((await listPosts(store)).map((p) => p.id)).toEqual([third.id, second.id, first.id]);
    });

    it("puts the later-created post first when timestamps are equal", async () => {
      const first = await createPost(store, { title: "First", content: "" });
      const second = await createPost(store, { title: "Second", content: "" });

      expect((await listPosts(store)).map((p) => p.id)).toEqual([second.id, first.id]);
    });
  });

  describe("searchPosts", () => {
    beforeEach(async () => {
      await createPost(store, { title: "Learning MCP", content: "Tools and resources", tags: [] });
      await createPost(store, { title: "Cooking", content: "A pasta recipe", tags: ["food"] });
      await createPost(store, { title: "Notes", content: "Nothing here", tags: ["Protocols"] });
    });

    it("matches the title case-insensitively", async () => {
      expect((await searchPosts(store, "mcp")).map((p) => p.title)).toEqual(["Learning MCP"]);
    });

    it("matches the content", async () => {
      expect((await searchPosts(store, "PASTA")).map((p) => p.title)).toEqual(["Cooking"]);
    });

    it("matches tags", async () => {
      expect((await searchPosts(store, "protocol")).map((p) => p.title)).toEqual(["Notes"]);
    });

    it("returns an empty list when nothing matches", async () => {
      expect(await searchPosts(store, "zebra")).toEqual([]);
    });

    it("returns all posts for a blank query", async () => {
      expect(await searchPosts(store, "  ")).toHaveLength(3);
    });
  });

  describe("updatePost", () => {
    it("changes only the given fields and bumps updatedAt", async () => {
      const post = await createPost(store, { title: "Hello", content: "Old", tags: ["a"] });
      vi.setSystemTime(new Date("2026-01-05T12:00:00.000Z"));

      const updated = await updatePost(store, post.id, { content: "New" });

      expect(updated).toEqual({
        ...post,
        content: "New",
        updatedAt: "2026-01-05T12:00:00.000Z",
      });
      expect(await getPost(store, post.id)).toEqual(updated);
    });

    it("can replace the title and tags", async () => {
      const post = await createPost(store, { title: "Hello", content: "x", tags: ["a"] });

      const updated = await updatePost(store, post.id, { title: "Bye", tags: [] });

      expect(updated.title).toBe("Bye");
      expect(updated.tags).toEqual([]);
      expect(updated.content).toBe("x");
    });

    it("throws PostNotFoundError for an unknown id", async () => {
      await expect(updatePost(store, MISSING_ID, { title: "x" })).rejects.toBeInstanceOf(
        PostNotFoundError,
      );
    });

    it.each([
      ["an empty update", {}],
      ["an empty title", { title: "" }],
      ["an empty tag", { tags: [""] }],
      ["an unknown field", { body: "x" }],
    ])("rejects %s", async (_name, input) => {
      const post = await createPost(store, { title: "Hello", content: "x" });

      await expect(updatePost(store, post.id, input)).rejects.toBeInstanceOf(PostValidationError);
      expect(await getPost(store, post.id)).toEqual(post);
    });
  });

  describe("deletePost", () => {
    it("removes the post permanently", async () => {
      const keep = await createPost(store, { title: "Keep", content: "" });
      const remove = await createPost(store, { title: "Remove", content: "" });

      await deletePost(store, remove.id);

      expect(await listPosts(store)).toEqual([keep]);
      await expect(getPost(store, remove.id)).rejects.toBeInstanceOf(PostNotFoundError);
    });

    it("throws PostNotFoundError for an unknown id", async () => {
      await expect(deletePost(store, MISSING_ID)).rejects.toBeInstanceOf(PostNotFoundError);
    });
  });
});

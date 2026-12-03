import type { GetBlobResult, GetCommandOptions, PutCommandOptions } from "@vercel/blob";
import { describe, expect, it } from "vitest";
import type { Post } from "@/lib/posts/types";
import { BlobStore, POSTS_BLOB_PATHNAME, type BlobClient } from "@/lib/storage/blob-store";

const post: Post = {
  id: "8a6e0804-2bd0-4672-b79d-d97027f9071a",
  title: "Hello",
  content: "# Hi",
  tags: ["intro"],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

// An in-memory stand-in for the Blob SDK that records every call and checks
// the options the store passes, so no network or token is needed.
class FakeBlob implements BlobClient {
  readonly blobs = new Map<string, string>();
  readonly gets: { pathname: string; options: GetCommandOptions }[] = [];
  readonly puts: { pathname: string; options: PutCommandOptions }[] = [];

  async get(pathname: string, options: GetCommandOptions): Promise<GetBlobResult | null> {
    this.gets.push({ pathname, options });
    const body = this.blobs.get(pathname);
    if (body === undefined) {
      return null;
    }
    return { statusCode: 200, stream: new Response(body).body } as GetBlobResult;
  }

  async put(pathname: string, body: string, options: PutCommandOptions): Promise<unknown> {
    this.puts.push({ pathname, options });
    if (this.blobs.has(pathname) && !options.allowOverwrite) {
      throw new Error("Blob already exists");
    }
    this.blobs.set(pathname, body);
    return { pathname };
  }
}

describe("BlobStore", () => {
  it("returns an empty list when the blob does not exist", async () => {
    const blob = new FakeBlob();

    expect(await new BlobStore(blob).readAll()).toEqual([]);
  });

  it("writes posts and reads them back from one private blob", async () => {
    const blob = new FakeBlob();
    const store = new BlobStore(blob);

    await store.writeAll([post]);
    await store.writeAll([post, { ...post, id: "second" }]);

    expect(await store.readAll()).toEqual([post, { ...post, id: "second" }]);
    expect([...blob.blobs.keys()]).toEqual([POSTS_BLOB_PATHNAME]);
    for (const call of blob.puts) {
      expect(call.pathname).toBe(POSTS_BLOB_PATHNAME);
      expect(call.options).toMatchObject({
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
      });
    }
  });

  it("reads from origin storage, bypassing the CDN cache", async () => {
    const blob = new FakeBlob();

    await new BlobStore(blob).readAll();

    expect(blob.gets).toEqual([
      { pathname: POSTS_BLOB_PATHNAME, options: { access: "private", useCache: false } },
    ]);
  });
});

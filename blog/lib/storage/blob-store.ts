import { get, put, type GetBlobResult, type GetCommandOptions, type PutCommandOptions } from "@vercel/blob";
import type { Post } from "@/lib/posts/types";
import type { PostStore } from "./types";

export const POSTS_BLOB_PATHNAME = "posts.json";

// The two Blob SDK calls the store uses. Tests pass a fake with the same shape.
export interface BlobClient {
  get(pathname: string, options: GetCommandOptions): Promise<GetBlobResult | null>;
  put(pathname: string, body: string, options: PutCommandOptions): Promise<unknown>;
}

const vercelBlob: BlobClient = { get, put };

// Keeps every post in one JSON blob, the Vercel Blob version of FileStore. The
// SDK finds its credentials in the environment (BLOB_READ_WRITE_TOKEN, or the
// OIDC token plus BLOB_STORE_ID that Vercel provides once a store is connected).
// Access is private: the blob can only be read with those credentials, never
// through a public URL.
//
// Writes are last-write-wins: two requests that change posts at the same time
// can overwrite each other. A production system would use a database or a
// conditional write (`ifMatch` with the blob's ETag).
export class BlobStore implements PostStore {
  constructor(
    private readonly blob: BlobClient = vercelBlob,
    private readonly pathname: string = POSTS_BLOB_PATHNAME,
  ) {}

  async readAll(): Promise<Post[]> {
    // useCache: false reads from origin storage instead of Vercel's CDN cache,
    // which can serve the previous version of the blob for a while after an
    // overwrite. Without it, a post created a second ago could be missing.
    const result = await this.blob.get(this.pathname, { access: "private", useCache: false });
    if (result === null) {
      return [];
    }
    if (result.statusCode !== 200) {
      throw new Error(`Unexpected status ${result.statusCode} reading blob ${this.pathname}`);
    }
    return JSON.parse(await new Response(result.stream).text()) as Post[];
  }

  async writeAll(posts: Post[]): Promise<void> {
    await this.blob.put(this.pathname, JSON.stringify(posts, null, 2) + "\n", {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
  }
}

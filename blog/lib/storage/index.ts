import { BlobStore } from "./blob-store";
import { FileStore } from "./file-store";
import type { PostStore } from "./types";

export type { PostStore } from "./types";
export { BlobStore } from "./blob-store";
export { FileStore } from "./file-store";
export { MemoryStore } from "./memory-store";

type Env = Record<string, string | undefined>;

export const BLOB_NOT_CONNECTED_MESSAGE =
  "No Vercel Blob store is connected to this project, so posts cannot be saved: " +
  "Vercel's filesystem is read-only. In the Vercel dashboard, create a private Blob store, " +
  "connect it to this project, then redeploy.";

export class StorageNotConfiguredError extends Error {}

// On Vercel without a Blob store, reads find no file and return no posts, and
// writes fail with an explanation instead of an obscure EROFS error.
class BlobNotConnectedStore extends FileStore {
  async writeAll(): Promise<void> {
    throw new StorageNotConfiguredError(BLOB_NOT_CONNECTED_MESSAGE);
  }
}

// The store is chosen from the environment, so the same code runs locally and
// on Vercel. A Vercel function's filesystem is read-only and not shared between
// instances, so a deployment needs Vercel Blob. Connecting a Blob store to a
// project gives it BLOB_STORE_ID (used with the OIDC token Vercel provides at
// runtime), and optionally BLOB_READ_WRITE_TOKEN; the Blob SDK accepts either.
// With neither set (local development), posts stay in the local JSON file.
export function createStore(env: Env = process.env): PostStore {
  if (env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID) {
    return new BlobStore();
  }
  if (env.VERCEL) {
    return new BlobNotConnectedStore();
  }
  return new FileStore();
}

let store: PostStore | undefined;

export function getStore(): PostStore {
  store ??= createStore();
  return store;
}

import { describe, expect, it } from "vitest";
import {
  BLOB_NOT_CONNECTED_MESSAGE,
  BlobStore,
  FileStore,
  StorageNotConfiguredError,
  createStore,
} from "@/lib/storage";

describe("createStore", () => {
  it("uses the local file store when no Blob credentials are set", () => {
    const store = createStore({});

    expect(store).toBeInstanceOf(FileStore);
  });

  it("uses Vercel Blob when a read-write token is set", () => {
    expect(createStore({ BLOB_READ_WRITE_TOKEN: "test-token" })).toBeInstanceOf(BlobStore);
  });

  it("uses Vercel Blob when a connected store's id is set", () => {
    expect(createStore({ BLOB_STORE_ID: "store_test", VERCEL: "1" })).toBeInstanceOf(BlobStore);
  });

  it("explains how to connect a Blob store when writing on Vercel without one", async () => {
    const store = createStore({ VERCEL: "1" });

    await expect(store.writeAll([])).rejects.toThrow(StorageNotConfiguredError);
    await expect(store.writeAll([])).rejects.toThrow(BLOB_NOT_CONNECTED_MESSAGE);
  });
});

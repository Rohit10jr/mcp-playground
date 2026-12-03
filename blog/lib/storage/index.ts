import { FileStore } from "./file-store";
import type { PostStore } from "./types";

export type { PostStore } from "./types";
export { FileStore } from "./file-store";
export { MemoryStore } from "./memory-store";

let store: PostStore | undefined;

export function getStore(): PostStore {
  store ??= new FileStore();
  return store;
}

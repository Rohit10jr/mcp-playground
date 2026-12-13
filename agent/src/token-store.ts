import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeLogin, type LoginStore, type StoredLogin } from "./login-store.ts";

export type { StoredLogin } from "./login-store.ts";

// The terminal agent's LoginStore: one JSON file per server,
// `<tokensDir>/<server name>.json`. The tokens are as good as a password
// for that account, so the directory is private to the
// user (0700), each file is readable only by the user (0600), and
// agent/.tokens/ is ignored by Git.
export class TokenStore implements LoginStore {
  readonly path: string;
  private readonly dir: string;
  private readonly serverUrl: string;

  constructor(dir: string, serverName: string, serverUrl: string) {
    this.dir = dir;
    this.serverUrl = serverUrl;
    this.path = join(dir, `${serverName}.json`);
  }

  // A file written for another URL (the server's URL was changed in the
  // config) belongs to another server, so it is ignored.
  read(): StoredLogin {
    let stored: StoredLogin;
    try {
      stored = JSON.parse(readFileSync(this.path, "utf8")) as StoredLogin;
    } catch {
      return { serverUrl: this.serverUrl };
    }
    return stored.serverUrl === this.serverUrl ? stored : { serverUrl: this.serverUrl };
  }

  update(change: Partial<Omit<StoredLogin, "serverUrl">>): void {
    const next = mergeLogin(this.read(), this.serverUrl, change);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    // `mode` only applies when the file is created; make sure of it anyway.
    chmodSync(this.path, 0o600);
  }

  delete(): void {
    rmSync(this.path, { force: true });
  }
}

// Removes every stored login; returns the files it deleted.
export function deleteAllLogins(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return names.map((name) => {
    const path = join(dir, name);
    rmSync(path, { force: true });
    return path;
  });
}

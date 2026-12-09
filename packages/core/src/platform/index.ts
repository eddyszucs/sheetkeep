/**
 * Platform ports. The core package never imports `chrome`, `window`,
 * `document` or any Google SDK; the host application supplies these.
 */

export interface TokenProvider {
  /** Returns a valid access token, prompting the user if interactive is true. */
  getToken(opts: { interactive: boolean }): Promise<string>;
  /** Drops the cached token so the next call re-mints it. */
  invalidate(): Promise<void>;
  /** Scopes actually granted, for verification. */
  grantedScopes(): Promise<string[]>;
}

export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
}

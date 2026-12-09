import type { KeyValueStore } from '@sheetkeep/core';

/**
 * chrome.storage.local adapter. Only config, ciphertext, salts, parameters,
 * settings and the ciphertext pending queue ever enter this store.
 */
export class ChromeKeyValueStore implements KeyValueStore {
  async get<T>(key: string): Promise<T | undefined> {
    const result = await chrome.storage.local.get(key);
    return result[key] as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    await chrome.storage.local.set({ [key]: value });
  }

  async remove(key: string): Promise<void> {
    await chrome.storage.local.remove(key);
  }

  async clear(): Promise<void> {
    await chrome.storage.local.clear();
  }
}

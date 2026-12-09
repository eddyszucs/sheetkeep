import { SheetsClient } from '@sheetkeep/core';
import { ChromeKeyValueStore } from './chrome-storage.js';
import { ChromeTokenProvider, getAccountEmail } from './chrome-tokens.js';

export const store = new ChromeKeyValueStore();
export const tokens = new ChromeTokenProvider();

export function createSheetsClient(): SheetsClient {
  return new SheetsClient({
    tokens,
    fetchImpl: (input, init) => globalThis.fetch(input, init),
  });
}

export { getAccountEmail };

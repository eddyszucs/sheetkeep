import type { RawVaultRow, VaultEntry } from '../crypto/types.js';
import type { GeneratorOptions } from '../generator/generator.js';

export interface VaultConfig {
  spreadsheetId: string;
  spreadsheetTitle: string;
  vaultSheetId: number;
  accountEmail: string;
  schemaVersion: number;
}

export interface LockoutState {
  fails: number;
  lockedUntil: number;
}

export interface VaultSettings {
  idleTimeoutMs: number;
  clipboardClearMs: number;
  generator: GeneratorOptions;
}

export interface CachedRows {
  rows: RawVaultRow[];
  fetchedAt: number;
}

export interface CachedMeta {
  rows: [string, string][];
  fetchedAt: number;
}

export type PendingWrite =
  | { op: 'create' | 'update'; id: string; version: number; row: RawVaultRow }
  | { op: 'delete'; id: string; version: number };

export interface UnlockResult {
  entries: VaultEntry[];
  offline: boolean;
  unreadable: number;
  schemaVersion: number;
  pending: number;
}

export interface FlushResult {
  flushed: number;
  remaining: number;
  error: string | null;
}

export interface ExportMetaRow {
  key: string;
  value: string;
}

export interface VaultExport {
  format: 'sheetkeep-export';
  formatVersion: 1;
  exportedAt: string;
  meta: ExportMetaRow[];
  rows: RawVaultRow[];
}

export const STORAGE_KEYS = {
  config: 'config',
  cacheRows: 'cache.rows',
  cacheMeta: 'cache.meta',
  lockout: 'lockout',
  settings: 'settings',
  pending: 'pending',
} as const;

export const DEFAULT_SETTINGS: VaultSettings = {
  idleTimeoutMs: 5 * 60_000,
  clipboardClearMs: 20_000,
  generator: {
    length: 20,
    lowercase: true,
    uppercase: true,
    digits: true,
    symbols: true,
    excludeAmbiguous: false,
  },
};

export const MAX_LOCKOUT_MS = 15 * 60_000;
export const LOCKOUT_THRESHOLD = 5;

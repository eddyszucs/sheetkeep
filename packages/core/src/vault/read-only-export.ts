import type { KeyValueStore } from '../platform/index.js';
import type { VaultSheetsApi } from '../sheets/types.js';
import { parseMetaRows, parseVaultRows } from './parsing.js';
import {
  STORAGE_KEYS,
  type CachedMeta,
  type CachedRows,
  type VaultConfig,
  type VaultExport,
} from './types.js';

export interface ReadOnlyExportDeps {
  sheets: VaultSheetsApi;
  store: KeyValueStore;
  config: VaultConfig;
  now?: () => number;
}

/**
 * Reads the sheet without deriving a key and returns the ciphertext export.
 * Used when the sheet's schema is newer than this build: the app cannot write
 * or decrypt, but it can still hand the user a backup.
 */
export async function exportCiphertextReadOnly(
  deps: ReadOnlyExportDeps,
): Promise<VaultExport> {
  let metaValues: string[][];
  let rowValues: string[][];

  try {
    [metaValues, rowValues] = await Promise.all([
      deps.sheets.readRows(deps.config.spreadsheetId, 'meta!A2:B'),
      deps.sheets.readRows(deps.config.spreadsheetId, 'vault!A2:E'),
    ]);
  } catch (error) {
    const cachedMeta = await deps.store.get<CachedMeta>(STORAGE_KEYS.cacheMeta);
    const cachedRows = await deps.store.get<CachedRows>(STORAGE_KEYS.cacheRows);
    if (!cachedMeta?.rows?.length || !cachedRows?.rows) throw error;
    metaValues = cachedMeta.rows;
    rowValues = cachedRows.rows.map((row) => [
      row.id,
      String(row.version),
      row.updated_at,
      row.data,
      row.key_id,
    ]);
  }

  return {
    format: 'sheetkeep-export',
    formatVersion: 1,
    exportedAt: new Date((deps.now ?? (() => Date.now()))()).toISOString(),
    meta: parseMetaRows(metaValues).map((row) => ({ key: row.key, value: row.value })),
    rows: parseVaultRows(rowValues).map((parsed) => ({ ...parsed.row })),
  };
}

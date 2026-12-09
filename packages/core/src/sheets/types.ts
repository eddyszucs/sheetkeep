import type { RawVaultRow } from '../crypto/types.js';

export const VAULT_HEADER = ['id', 'version', 'updated_at', 'data', 'key_id'] as const;
export const META_HEADER = ['key', 'value'] as const;
export const VAULT_TAB = 'vault';
export const META_TAB = 'meta';

export interface SpreadsheetMeta {
  title: string;
  sheets: { sheetId: number; title: string }[];
}

export interface CreatedSpreadsheet {
  spreadsheetId: string;
  vaultSheetId: number;
}

export interface ValueRange {
  range: string;
  values: string[][];
}

export interface AppendResult {
  updatedRange?: string;
  rowIndex?: number;
}

/**
 * The part of the Sheets client the vault repository depends on. Keeping it
 * as an interface lets repository tests run against an in-memory sheet and
 * makes the boundary obvious.
 */
export interface VaultSheetsApi {
  getSpreadsheetMeta(id: string): Promise<SpreadsheetMeta>;
  readRows(id: string, range: string): Promise<string[][]>;
  getRow(id: string, sheet: string, rowIndex: number): Promise<string[]>;
  appendRow(id: string, range: string, row: string[]): Promise<AppendResult>;
  appendRows(id: string, range: string, rows: string[][]): Promise<AppendResult>;
  updateRow(id: string, range: string, row: string[]): Promise<void>;
  batchWrite(id: string, ranges: ValueRange[]): Promise<void>;
  deleteRow(id: string, sheetId: number, rowIndex: number): Promise<void>;
  deleteRows(id: string, sheetId: number, startIndex: number, endIndex: number): Promise<void>;
}

export type RawCell = string | number | boolean | null;

export function normalizeRows(values: unknown): string[][] {
  if (!Array.isArray(values)) return [];
  return values.map((row) => {
    if (!Array.isArray(row)) return [];
    return row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)));
  });
}

export function rowFromValues(values: string[], id: string): RawVaultRow | null {
  if (!id) return null;
  return {
    id,
    version: Number.parseInt(values[1] ?? '1', 10) || 1,
    updated_at: values[2] ?? '',
    data: values[3] ?? '',
    key_id: values[4] ?? '',
  };
}

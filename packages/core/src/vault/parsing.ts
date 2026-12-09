import type { RawVaultRow } from '../crypto/types.js';
import type { VaultKeyMeta } from '../crypto/types.js';

export interface ParsedVaultRow {
  row: RawVaultRow;
  /** 1-based sheet row number. Header is row 1. */
  rowIndex: number;
}

export interface ParsedMetaRow {
  key: string;
  value: string;
  /** 1-based sheet row number. Header is row 1. */
  rowIndex: number;
}

function cell(row: string[], index: number): string {
  return row[index] ?? '';
}

export function parseVaultRows(values: string[][], startRow = 2): ParsedVaultRow[] {
  const parsed: ParsedVaultRow[] = [];
  values.forEach((row, offset) => {
    const id = cell(row, 0).trim();
    if (!id) return; // trailing or blank row
    const versionNumber = Number.parseInt(cell(row, 1), 10);
    parsed.push({
      row: {
        id,
        version: Number.isFinite(versionNumber) && versionNumber > 0 ? versionNumber : 1,
        updated_at: cell(row, 2),
        data: cell(row, 3),
        key_id: cell(row, 4).trim(),
      },
      rowIndex: startRow + offset,
    });
  });
  return parsed;
}

export function parseMetaRows(values: string[][], startRow = 2): ParsedMetaRow[] {
  const parsed: ParsedMetaRow[] = [];
  values.forEach((row, offset) => {
    const key = cell(row, 0).trim();
    if (!key) return;
    parsed.push({ key, value: cell(row, 1), rowIndex: startRow + offset });
  });
  return parsed;
}

export function metaToMap(rows: ParsedMetaRow[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }
  return map;
}

export function parseKeyMeta(value: string | undefined): VaultKeyMeta | null {
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.kdf !== 'PBKDF2-SHA256' && candidate.algo !== 'PBKDF2-SHA256') return null;
  if (typeof candidate.iterations !== 'number' || !Number.isInteger(candidate.iterations)) {
    return null;
  }
  if (candidate.iterations < 1) return null;
  if (typeof candidate.salt !== 'string' || !candidate.salt) return null;
  if (typeof candidate.vault_check !== 'string' || !candidate.vault_check) return null;
  return {
    algo: 'PBKDF2-SHA256',
    iterations: candidate.iterations,
    salt: candidate.salt,
    vault_check: candidate.vault_check,
  };
}

export function keyMetaToJson(meta: VaultKeyMeta): string {
  return JSON.stringify({
    kdf: 'PBKDF2-SHA256',
    iterations: meta.iterations,
    salt: meta.salt,
    vault_check: meta.vault_check,
  });
}

export function rawRowToValues(row: RawVaultRow): string[] {
  return [row.id, String(row.version), row.updated_at, row.data, row.key_id];
}

export function indexRows(rows: ParsedVaultRow[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const entry of rows) {
    map.set(entry.row.id, entry.rowIndex);
  }
  return map;
}

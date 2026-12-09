import { ImportError } from '../errors.js';
import { KEY_ID_PATTERN, SUPPORTED_SCHEMA_VERSION, type RawVaultRow } from '../crypto/types.js';
import { parseKeyMeta } from './parsing.js';
import type { ExportMetaRow, VaultExport } from './types.js';

export const EXPORT_FORMAT = 'sheetkeep-export';
export const EXPORT_FORMAT_VERSION = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function inspectExport(input: unknown): VaultExport {
  if (!isRecord(input)) throw new ImportError('The file is not a Sheetkeep export.');
  if (input.format !== EXPORT_FORMAT) {
    throw new ImportError('The file is not a Sheetkeep export.');
  }
  if (input.formatVersion !== EXPORT_FORMAT_VERSION) {
    throw new ImportError(`Unsupported export format version: ${String(input.formatVersion)}.`);
  }
  if (typeof input.exportedAt !== 'string') {
    throw new ImportError('The export is missing its timestamp.');
  }
  if (!Array.isArray(input.meta)) throw new ImportError('The export has no meta rows.');
  if (!Array.isArray(input.rows)) throw new ImportError('The export has no vault rows.');

  const meta: ExportMetaRow[] = input.meta.map((item) => {
    if (!isRecord(item) || typeof item.key !== 'string' || typeof item.value !== 'string') {
      throw new ImportError('A meta row in the export is malformed.');
    }
    return { key: item.key, value: item.value };
  });

  const rows: RawVaultRow[] = input.rows.map((item) => {
    if (!isRecord(item)) throw new ImportError('A vault row in the export is malformed.');
    const id = item.id;
    const version = item.version;
    const updatedAt = item.updated_at;
    const data = item.data;
    const keyId = item.key_id;
    if (typeof id !== 'string' || !id) throw new ImportError('A vault row has no id.');
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      throw new ImportError('A vault row has an invalid version.');
    }
    if (typeof updatedAt !== 'string') throw new ImportError('A vault row has no timestamp.');
    if (typeof data !== 'string' || !data) throw new ImportError('A vault row has no ciphertext.');
    if (typeof keyId !== 'string' || !KEY_ID_PATTERN.test(keyId)) {
      throw new ImportError('A vault row has an invalid key id.');
    }
    return { id, version, updated_at: updatedAt, data, key_id: keyId };
  });

  const ids = new Set<string>();
  for (const row of rows) {
    if (ids.has(row.id)) throw new ImportError('The export contains duplicate row ids.');
    ids.add(row.id);
  }

  const metaMap = new Map(meta.map((row) => [row.key, row.value]));
  const schemaVersion = Number.parseInt(metaMap.get('schema_version') ?? '', 10);
  if (!Number.isFinite(schemaVersion) || schemaVersion < 1) {
    throw new ImportError('The export has no valid schema_version.');
  }
  if (schemaVersion > SUPPORTED_SCHEMA_VERSION) {
    throw new ImportError(
      `The export uses schema version ${schemaVersion}; this build supports ${SUPPORTED_SCHEMA_VERSION}.`,
    );
  }
  const activeKey = metaMap.get('active_key');
  if (!activeKey) throw new ImportError('The export has no active_key.');
  if (!parseKeyMeta(metaMap.get(`key.${activeKey}`))) {
    throw new ImportError('The export has no usable key entry for its active key.');
  }
  for (const row of rows) {
    if (!parseKeyMeta(metaMap.get(`key.${row.key_id}`))) {
      throw new ImportError(`The export has no key entry for row ${row.id}.`);
    }
  }

  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: input.exportedAt,
    meta,
    rows,
  };
}

export interface ExportSummary {
  entryCount: number;
  keyIds: string[];
  activeKey: string | null;
  schemaVersion: number;
  exportedAt: string;
}

export function summarizeExport(data: VaultExport): ExportSummary {
  const metaMap = new Map(data.meta.map((row) => [row.key, row.value]));
  return {
    entryCount: data.rows.length,
    keyIds: Array.from(new Set(data.rows.map((row) => row.key_id))).sort(),
    activeKey: metaMap.get('active_key') ?? null,
    schemaVersion: Number.parseInt(metaMap.get('schema_version') ?? '1', 10) || 1,
    exportedAt: data.exportedAt,
  };
}

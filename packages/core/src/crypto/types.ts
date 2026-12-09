export interface KdfParams {
  algo: 'PBKDF2-SHA256';
  iterations: number;
}

export interface VaultRecord {
  site: string;
  email: string;
  username: string;
  password: string;
  comment: string;
}

export interface VaultEntry {
  id: string;
  version: number;
  updatedAt: string;
  record: VaultRecord;
  /** True while the change exists only locally, in the pending queue. */
  pending?: boolean;
}

export interface RawVaultRow {
  id: string;
  version: number;
  updated_at: string;
  data: string;
  key_id: string;
}

export interface VaultKeyMeta extends KdfParams {
  salt: string;
  vault_check: string;
}

export const SUPPORTED_SCHEMA_VERSION = 1;
export const DEFAULT_KDF_ITERATIONS = 600_000;
export const KEY_ID_PATTERN = /^[0-9a-f]{8}$/;

export function isVaultRecord(value: unknown): value is VaultRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.site === 'string' &&
    typeof candidate.email === 'string' &&
    typeof candidate.username === 'string' &&
    typeof candidate.password === 'string' &&
    typeof candidate.comment === 'string'
  );
}

export function normalizeRecord(value: Partial<VaultRecord>): VaultRecord {
  return {
    site: (value.site ?? '').trim(),
    email: (value.email ?? '').trim(),
    username: (value.username ?? '').trim(),
    password: value.password ?? '',
    comment: (value.comment ?? '').trim(),
  };
}

export function validateRecord(record: VaultRecord): string | null {
  if (!record.site) return 'Site is required.';
  if (!record.password) return 'Password is required.';
  if (!record.email && !record.username) return 'Enter an email or a username.';
  return null;
}

export function recordAad(schemaVersion: number, id: string, version: number): string {
  return `${schemaVersion}|${id}|${version}`;
}

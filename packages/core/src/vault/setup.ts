import { base64ToBytes, bytesToBase64 } from '../crypto/base64.js';
import {
  DEFAULT_KDF_ITERATIONS,
  SUPPORTED_SCHEMA_VERSION,
  type VaultKeyMeta,
} from '../crypto/types.js';
import { VaultCrypto } from '../crypto/vault-crypto.js';
import type { KeyValueStore } from '../platform/index.js';
import type { CreatedSpreadsheet, VaultSheetsApi } from '../sheets/types.js';
import { keyMetaToJson } from './parsing.js';
import { DEFAULT_SETTINGS, STORAGE_KEYS, type VaultConfig } from './types.js';

export interface VaultSetupSheetsApi extends VaultSheetsApi {
  createVaultSpreadsheet(title: string): Promise<CreatedSpreadsheet>;
}

export interface CreateVaultOptions {
  title: string;
  passphrase: string;
  accountEmail?: string;
  /** Tests use a lower cost; production always uses 600,000. */
  iterations?: number;
}

export interface CreateVaultDeps {
  sheets: VaultSetupSheetsApi;
  store: KeyValueStore;
  now?: () => number;
}

export const MIN_PASSPHRASE_LENGTH = 12;

export function validateNewPassphrase(passphrase: string): string | null {
  if (Array.from(passphrase).length < MIN_PASSPHRASE_LENGTH) {
    return `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`;
  }
  return null;
}

/**
 * First setup: create the spreadsheet, derive the first vault key, write its
 * meta entry and store the non-secret config locally.
 */
export async function createVault(
  deps: CreateVaultDeps,
  options: CreateVaultOptions,
): Promise<VaultConfig> {
  const title = options.title.trim();
  if (!title) throw new Error('Give the spreadsheet a name.');
  const passphraseError = validateNewPassphrase(options.passphrase);
  if (passphraseError) throw new Error(passphraseError);

  const { sheets, store } = deps;
  const now = deps.now ?? (() => Date.now());
  const createdAt = new Date(now()).toISOString();
  const created = await sheets.createVaultSpreadsheet(title);

  const salt = VaultCrypto.randomBytes(16);
  const params = {
    algo: 'PBKDF2-SHA256' as const,
    iterations: options.iterations ?? DEFAULT_KDF_ITERATIONS,
  };
  const key = await VaultCrypto.deriveVaultKey(options.passphrase, salt, params);
  const keyId = VaultCrypto.newKeyId();
  const vaultCheck = await VaultCrypto.makeVaultCheck(key);
  const keyMeta: VaultKeyMeta = {
    ...params,
    salt: bytesToBase64(salt),
    vault_check: vaultCheck,
  };

  // `createVaultSpreadsheet` wrote the header, schema_version and created_at.
  // Append the key and active_key rows immediately after them.
  const existingMeta = await sheets.readRows(created.spreadsheetId, 'meta!A2:B');
  const startRow = existingMeta.length + 2;
  await sheets.batchWrite(created.spreadsheetId, [
    {
      range: `meta!A${startRow}:B${startRow + 1}`,
      values: [
        ['active_key', keyId],
        [`key.${keyId}`, keyMetaToJson(keyMeta)],
      ],
    },
  ]);

  const config: VaultConfig = {
    spreadsheetId: created.spreadsheetId,
    spreadsheetTitle: title,
    vaultSheetId: created.vaultSheetId,
    accountEmail: options.accountEmail ?? '',
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
  };

  await store.set(STORAGE_KEYS.config, config);
  await store.set(STORAGE_KEYS.lockout, { fails: 0, lockedUntil: 0 });
  await store.set(STORAGE_KEYS.settings, DEFAULT_SETTINGS);
  await store.set(STORAGE_KEYS.cacheMeta, {
    rows: [
      ['schema_version', String(SUPPORTED_SCHEMA_VERSION)],
      ['created_at', createdAt],
      ['active_key', keyId],
      [`key.${keyId}`, keyMetaToJson(keyMeta)],
    ],
    fetchedAt: now(),
  });
  await store.set(STORAGE_KEYS.cacheRows, { rows: [], fetchedAt: now() });
  await store.set(STORAGE_KEYS.pending, []);

  return config;
}

export function decodeSalt(salt: string): Uint8Array {
  return base64ToBytes(salt);
}

import { base64ToBytes, bytesToBase64 } from '../crypto/base64.js';
import {
  KEY_ID_PATTERN,
  SUPPORTED_SCHEMA_VERSION,
  normalizeRecord,
  recordAad,
  validateRecord,
  type RawVaultRow,
  type VaultEntry,
  type VaultKeyMeta,
  type VaultRecord,
} from '../crypto/types.js';
import { VaultCrypto } from '../crypto/vault-crypto.js';
import {
  ConflictError,
  ImportError,
  LockoutError,
  NotUnlockedError,
  SchemaVersionError,
  SheetsApiError,
  VaultCorruptError,
  VaultError,
  WrongPassphraseError,
} from '../errors.js';
import type { KeyValueStore } from '../platform/index.js';
import type { VaultSheetsApi } from '../sheets/types.js';
import { inspectExport } from './export.js';
import {
  indexRows,
  keyMetaToJson,
  metaToMap,
  parseKeyMeta,
  parseMetaRows,
  parseVaultRows,
  rawRowToValues,
  type ParsedMetaRow,
} from './parsing.js';
import { validateNewPassphrase } from './setup.js';
import {
  DEFAULT_SETTINGS,
  LOCKOUT_THRESHOLD,
  MAX_LOCKOUT_MS,
  STORAGE_KEYS,
  type CachedMeta,
  type CachedRows,
  type FlushResult,
  type LockoutState,
  type PendingWrite,
  type UnlockResult,
  type VaultConfig,
  type VaultExport,
  type VaultSettings,
} from './types.js';

export interface VaultRepositoryDeps {
  sheets: VaultSheetsApi;
  store: KeyValueStore;
  config: VaultConfig;
  crypto?: typeof VaultCrypto;
  now?: () => number;
  uuid?: () => string;
}

export interface UpdateOptions {
  /** Skip the optimistic guard after the user confirmed an overwrite. */
  force?: boolean;
  /** The remote version the user chose to overwrite. */
  baseVersion?: number;
}

export interface ImportResult {
  mode: 'merge' | 'replace';
  imported: number;
  locked: boolean;
}

export interface SyncState {
  offline: boolean;
  lastSyncedAt: number | null;
  unreadable: number;
  pending: number;
  error: string | null;
  errorCode: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error.';
}

function codeOf(error: unknown): string | null {
  if (error instanceof SheetsApiError) return error.code;
  if (error instanceof VaultError) return error.code;
  return null;
}

function parseVersion(value: string[]): number | null {
  const parsed = Number.parseInt(value[1] ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export class VaultRepository {
  readonly config: VaultConfig;

  private readonly sheets: VaultSheetsApi;
  private readonly store: KeyValueStore;
  private readonly crypto: typeof VaultCrypto;
  private readonly now: () => number;
  private readonly uuid: () => string;

  private key: CryptoKey | null = null;
  private keyId: string | null = null;
  private readonly keys = new Map<string, CryptoKey>();

  private entries = new Map<string, VaultEntry>();
  private rawRows: RawVaultRow[] = [];
  private rowIndex = new Map<string, number>();
  private metaEntries: ParsedMetaRow[] = [];
  private schemaVersion: number;
  private pending: PendingWrite[] = [];

  private offline = false;
  private loadedFromCache = false;
  private lastSyncedAt: number | null = null;
  private lastError: string | null = null;
  private lastErrorCode: string | null = null;
  private unreadable = 0;

  constructor(deps: VaultRepositoryDeps) {
    this.sheets = deps.sheets;
    this.store = deps.store;
    this.config = deps.config;
    this.crypto = deps.crypto ?? VaultCrypto;
    this.now = deps.now ?? (() => Date.now());
    this.uuid = deps.uuid ?? (() => VaultCrypto.randomUuid());
    this.schemaVersion = deps.config.schemaVersion || SUPPORTED_SCHEMA_VERSION;
  }

  isUnlocked(): boolean {
    return this.key !== null;
  }

  /** Reads meta and vault, derives the key, verifies it and decrypts into memory. */
  async unlock(passphrase: string): Promise<UnlockResult> {
    if (this.key) return this.snapshot();

    const now = this.now();
    const lockout = await this.readLockout();
    if (lockout.lockedUntil > now) {
      throw new LockoutError(lockout.lockedUntil - now, lockout.lockedUntil);
    }

    let metaValues: string[][];
    let rowValues: string[][];
    let offline = false;
    let offlineError: unknown = null;
    let cachedRows: CachedRows | undefined;

    try {
      [metaValues, rowValues] = await Promise.all([
        this.sheets.readRows(this.config.spreadsheetId, 'meta!A2:B'),
        this.sheets.readRows(this.config.spreadsheetId, 'vault!A2:E'),
      ]);
    } catch (error) {
      const cachedMeta = await this.store.get<CachedMeta>(STORAGE_KEYS.cacheMeta);
      cachedRows = await this.store.get<CachedRows>(STORAGE_KEYS.cacheRows);
      if (!cachedMeta?.rows?.length || !cachedRows?.rows) throw error;
      metaValues = cachedMeta.rows;
      rowValues = cachedRows.rows.map(rawRowToValues);
      offline = true;
      offlineError = error;
    }

    try {
      const meta = this.readMeta(metaValues);
      const key = await this.crypto.deriveVaultKey(passphrase, base64ToBytes(meta.keyMeta.salt), {
        algo: meta.keyMeta.algo,
        iterations: meta.keyMeta.iterations,
      });
      const verified = await this.crypto.verifyVaultCheck(key, meta.keyMeta.vault_check);
      if (!verified) {
        throw await this.buildWrongPassphraseError();
      }
      await this.resetLockout();

      this.key = key;
      this.keyId = meta.activeKeyId;
      this.keys.set(meta.activeKeyId, key);
      this.schemaVersion = meta.schemaVersion;
      this.metaEntries = meta.entries;
      this.pending = (await this.store.get<PendingWrite[]>(STORAGE_KEYS.pending)) ?? [];
      this.offline = offline;
      this.loadedFromCache = offline;
      this.lastSyncedAt = offline ? (cachedRows?.fetchedAt ?? now) : now;
      this.lastError = offline ? messageOf(offlineError) : null;
      this.lastErrorCode = offline ? codeOf(offlineError) : null;

      await this.decryptRows(rowValues);
      await this.overlayPending();
      await this.persist();

      if (!offline) {
        const flush = await this.flushPendingInternal();
        if (flush.error) {
          this.lastError = flush.error;
          this.lastErrorCode = 'SYNC';
        }
      }

      return this.snapshot();
    } catch (error) {
      this.lock();
      throw error;
    }
  }

  /** Drops every decrypted value and every key reference from memory. */
  lock(): void {
    this.key = null;
    this.keyId = null;
    this.keys.clear();
    this.entries = new Map();
    this.rawRows = [];
    this.rowIndex = new Map();
    this.metaEntries = [];
    this.pending = [];
    this.unreadable = 0;
    this.offline = false;
    this.loadedFromCache = false;
    this.lastError = null;
    this.lastErrorCode = null;
  }

  list(sort: 'site' | 'updated' = 'site'): VaultEntry[] {
    const entries = Array.from(this.entries.values());
    if (sort === 'updated') {
      entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } else {
      entries.sort(
        (a, b) => a.record.site.localeCompare(b.record.site) || a.id.localeCompare(b.id),
      );
    }
    return entries;
  }

  search(query: string, sort: 'site' | 'updated' = 'site'): VaultEntry[] {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return this.list(sort);
    return this.list(sort).filter((entry) => {
      const record = entry.record;
      return [record.site, record.email, record.username, record.comment].some((value) =>
        value.toLocaleLowerCase().includes(needle),
      );
    });
  }

  getEntry(id: string): VaultEntry | undefined {
    return this.entries.get(id);
  }

  async add(input: VaultRecord): Promise<VaultEntry> {
    this.requireUnlocked();
    const record = normalizeRecord(input);
    const validation = validateRecord(record);
    if (validation) throw new Error(validation);
    await this.retryPendingBeforeWrite();

    const id = this.uuid();
    const version = 1;
    const updatedAt = new Date(this.now()).toISOString();
    const raw: RawVaultRow = {
      id,
      version,
      updated_at: updatedAt,
      data: await this.crypto.encryptRecord(
        this.requireKey(),
        record,
        recordAad(this.schemaVersion, id, version),
      ),
      key_id: this.requireKeyId(),
    };
    const entry: VaultEntry = { id, version, updatedAt, record, pending: true };

    this.entries.set(id, entry);
    this.rawRows.push(raw);
    this.rowIndex.delete(id);
    await this.queueUpsert(raw, 'create');
    await this.persist();

    try {
      const result = await this.sheets.appendRow(this.config.spreadsheetId, 'vault!A:E', rawRowToValues(raw));
      if (result.rowIndex) this.rowIndex.set(id, result.rowIndex);
      await this.removePending({ op: 'create', id, version });
      entry.pending = false;
      this.offline = false;
      this.loadedFromCache = false;
      this.lastSyncedAt = this.now();
      this.clearErrorIfSynced();
    } catch (error) {
      entry.pending = true;
      this.setError(error);
    }

    await this.persist();
    return entry;
  }

  async update(id: string, input: VaultRecord, options: UpdateOptions = {}): Promise<VaultEntry> {
    this.requireUnlocked();
    const record = normalizeRecord(input);
    const validation = validateRecord(record);
    if (validation) throw new Error(validation);
    await this.retryPendingBeforeWrite();

    const current = this.entries.get(id);
    if (!current) throw new VaultCorruptError('That entry is not in the loaded vault.');
    let index = this.rowIndex.get(id);
    if (!this.offline && !options.force) {
      if (!index) {
        await this.reloadRows();
        index = this.rowIndex.get(id);
      }
      if (!index) throw new ConflictError(id, current.version, null);
      await this.assertCurrentVersion(id, index, current.version);
    }

    const baseVersion = options.force ? (options.baseVersion ?? current.version) : current.version;
    const version = baseVersion + 1;
    const updatedAt = new Date(this.now()).toISOString();
    const raw: RawVaultRow = {
      id,
      version,
      updated_at: updatedAt,
      data: await this.crypto.encryptRecord(
        this.requireKey(),
        record,
        recordAad(this.schemaVersion, id, version),
      ),
      key_id: this.requireKeyId(),
    };
    const entry: VaultEntry = { id, version, updatedAt, record, pending: true };

    this.entries.set(id, entry);
    const existingRaw = this.rawRows.findIndex((row) => row.id === id);
    if (existingRaw >= 0) this.rawRows[existingRaw] = raw;
    else this.rawRows.push(raw);

    const hadPendingCreate = this.pending.some(
      (pending) => pending.id === id && pending.op === 'create',
    );
    await this.queueUpsert(raw, hadPendingCreate ? 'create' : 'update');
    await this.persist();

    if (this.offline) return entry;

    try {
      index = this.rowIndex.get(id);
      if (!index) {
        await this.reloadRows();
        index = this.rowIndex.get(id);
      }
      if (!index) throw new ConflictError(id, current.version, null);
      await this.sheets.updateRow(
        this.config.spreadsheetId,
        `vault!A${index}:E${index}`,
        rawRowToValues(raw),
      );
      await this.removePending({ op: hadPendingCreate ? 'create' : 'update', id, version });
      entry.pending = false;
      this.offline = false;
      this.loadedFromCache = false;
      this.lastSyncedAt = this.now();
      this.clearErrorIfSynced();
    } catch (error) {
      if (error instanceof ConflictError) throw error;
      entry.pending = true;
      this.setError(error);
    }

    await this.persist();
    return entry;
  }

  async remove(id: string, options: UpdateOptions = {}): Promise<void> {
    this.requireUnlocked();
    await this.retryPendingBeforeWrite();
    const current = this.entries.get(id);
    if (!current) throw new VaultCorruptError('That entry is not in the loaded vault.');

    const pendingCreate = this.pending.find(
      (pending) => pending.id === id && pending.op === 'create',
    );
    if (pendingCreate) {
      this.pending = this.pending.filter((pending) => pending.id !== id);
      this.entries.delete(id);
      this.rawRows = this.rawRows.filter((row) => row.id !== id);
      this.rowIndex.delete(id);
      await this.persist();
      return;
    }

    let index = this.rowIndex.get(id);
    if (!this.offline && !options.force) {
      if (!index) {
        await this.reloadRows();
        index = this.rowIndex.get(id);
      }
      if (!index) throw new ConflictError(id, current.version, null);
      await this.assertCurrentVersion(id, index, current.version);
    }

    this.entries.delete(id);
    this.rawRows = this.rawRows.filter((row) => row.id !== id);
    this.rowIndex.delete(id);
    this.pending = this.pending.filter((pending) => pending.id !== id);
    this.pending.push({ op: 'delete', id, version: current.version });
    await this.persist();

    if (this.offline) return;

    try {
      if (!index) {
        await this.reloadRows();
        index = this.rowIndex.get(id);
      }
      if (index) {
        await this.sheets.deleteRow(this.config.spreadsheetId, this.config.vaultSheetId, index);
      }
      await this.removePending({ op: 'delete', id, version: current.version });
      this.offline = false;
      this.loadedFromCache = false;
      this.lastSyncedAt = this.now();
      this.clearErrorIfSynced();
      try {
        await this.reloadRows();
      } catch (error) {
        this.setError(error);
      }
    } catch (error) {
      this.setError(error);
    }

    await this.persist();
  }

  async refresh(): Promise<UnlockResult> {
    this.requireUnlocked();
    const flush = await this.flushPendingInternal();
    await this.reloadAll();
    if (flush.error) {
      this.lastError = flush.error;
      this.lastErrorCode = 'SYNC';
    }
    return this.snapshot();
  }

  async flushPending(): Promise<FlushResult> {
    this.requireUnlocked();
    return this.flushPendingInternal();
  }

  async changePassphrase(current: string, next: string): Promise<void> {
    this.requireUnlocked();
    const nextError = validateNewPassphrase(next);
    if (nextError) throw new Error(nextError);
    if (current === next) throw new Error('Choose a different passphrase.');

    const flush = await this.flushPendingInternal();
    if (flush.remaining > 0) {
      throw new Error('Sync or discard local changes before changing the passphrase.');
    }
    await this.reloadAll();
    if (this.unreadable > 0) {
      throw new VaultCorruptError(
        'Some rows cannot be decrypted, so they cannot be re-encrypted. Export the vault first.',
      );
    }

    const oldKeyId = this.requireKeyId();
    const metaMap = metaToMap(this.metaEntries);
    const currentKeyMeta = parseKeyMeta(metaMap.get(`key.${oldKeyId}`));
    if (!currentKeyMeta) throw new VaultCorruptError('The active key entry is missing.');

    const currentKey = await this.crypto.deriveVaultKey(
      current,
      base64ToBytes(currentKeyMeta.salt),
      { algo: currentKeyMeta.algo, iterations: currentKeyMeta.iterations },
    );
    if (!(await this.crypto.verifyVaultCheck(currentKey, currentKeyMeta.vault_check))) {
      throw await this.buildWrongPassphraseError();
    }

    const newKeyId = this.crypto.newKeyId();
    const newSalt = this.crypto.randomBytes(16);
    const newParams = { algo: 'PBKDF2-SHA256' as const, iterations: currentKeyMeta.iterations };
    const newKey = await this.crypto.deriveVaultKey(next, newSalt, newParams);
    const newKeyMeta: VaultKeyMeta = {
      ...newParams,
      salt: bytesToBase64(newSalt),
      vault_check: await this.crypto.makeVaultCheck(newKey),
    };
    const newKeyJson = keyMetaToJson(newKeyMeta);

    const spreadsheet = await this.sheets.getSpreadsheetMeta(this.config.spreadsheetId);
    const metaSheet = spreadsheet.sheets.find((sheet) => sheet.title === 'meta');
    if (!metaSheet) throw new VaultCorruptError('The meta tab is missing.');

    // Step 2 of the passphrase change: write the new key, then make it active.
    const appended = await this.sheets.appendRow(
      this.config.spreadsheetId,
      'meta!A:B',
      [`key.${newKeyId}`, newKeyJson],
    );
    let newMetaRowIndex = appended.rowIndex;
    if (!newMetaRowIndex) {
      const values = await this.sheets.readRows(this.config.spreadsheetId, 'meta!A2:B');
      this.metaEntries = parseMetaRows(values);
      newMetaRowIndex = this.metaEntries.find((row) => row.key === `key.${newKeyId}`)?.rowIndex;
    }
    if (!newMetaRowIndex) throw new VaultCorruptError('The new key row could not be located.');

    const activeEntry = this.metaEntries.find((row) => row.key === 'active_key');
    if (!activeEntry) throw new VaultCorruptError('The active_key meta row is missing.');
    await this.sheets.updateRow(
      this.config.spreadsheetId,
      `meta!A${activeEntry.rowIndex}:B${activeEntry.rowIndex}`,
      ['active_key', newKeyId],
    );

    this.metaEntries = this.metaEntries.filter((row) => row.key !== `key.${newKeyId}`);
    this.metaEntries.push({
      key: `key.${newKeyId}`,
      value: newKeyJson,
      rowIndex: newMetaRowIndex,
    });
    activeEntry.value = newKeyId;

    this.keys.set(newKeyId, newKey);
    this.key = newKey;
    this.keyId = newKeyId;

    // Step 3: rewrite every row with the new key. If this is interrupted, the
    // old key entry stays in meta and both keys remain decryptable in memory.
    const rowsToWrite: { index: number; raw: RawVaultRow }[] = [];
    for (const raw of this.rawRows) {
      const index = this.rowIndex.get(raw.id);
      const entry = this.entries.get(raw.id);
      if (!index || !entry) {
        throw new VaultCorruptError('The row index is incomplete; refresh before changing the passphrase.');
      }
      rowsToWrite.push({
        index,
        raw: {
          ...raw,
          data: await this.crypto.encryptRecord(
            newKey,
            entry.record,
            recordAad(this.schemaVersion, raw.id, raw.version),
          ),
          key_id: newKeyId,
        },
      });
    }

    const batchSize = 25;
    for (let offset = 0; offset < rowsToWrite.length; offset += batchSize) {
      const batch = rowsToWrite.slice(offset, offset + batchSize);
      await this.sheets.batchWrite(
        this.config.spreadsheetId,
        batch.map((item) => ({
          range: `vault!A${item.index}:E${item.index}`,
          values: [rawRowToValues(item.raw)],
        })),
      );
      for (const item of batch) {
        const position = this.rawRows.findIndex((row) => row.id === item.raw.id);
        if (position >= 0) this.rawRows[position] = item.raw;
      }
      await this.persist();
    }

    // Step 4: the old key entry can go once no row refers to it.
    const oldKeyEntry = this.metaEntries.find((row) => row.key === `key.${oldKeyId}`);
    if (oldKeyEntry) {
      try {
        await this.sheets.deleteRow(
          this.config.spreadsheetId,
          metaSheet.sheetId,
          oldKeyEntry.rowIndex,
        );
        this.metaEntries = this.metaEntries.filter((row) => row.key !== `key.${oldKeyId}`);
      } catch (error) {
        // A leftover key entry is harmless; do not fail the completed change.
        this.setError(error);
      }
    }
    this.keys.delete(oldKeyId);
    this.lastSyncedAt = this.now();
    await this.persist();
  }

  async exportVault(): Promise<VaultExport> {
    this.requireUnlocked();
    try {
      await this.reloadAll();
    } catch (error) {
      if (!this.rawRows.length || !this.metaEntries.length) throw error;
      this.offline = true;
      this.setError(error);
    }
    return {
      format: 'sheetkeep-export',
      formatVersion: 1,
      exportedAt: new Date(this.now()).toISOString(),
      meta: this.metaEntries.map((row) => ({ key: row.key, value: row.value })),
      rows: this.rawRows.map((row) => ({ ...row })),
    };
  }

  async importVault(input: unknown, mode: 'merge' | 'replace'): Promise<ImportResult> {
    this.requireUnlocked();
    const data = inspectExport(input);
    if (mode === 'replace') {
      return this.replaceWithExport(data);
    }
    return this.mergeExport(data);
  }

  async getSettings(): Promise<VaultSettings> {
    const stored = await this.store.get<Partial<VaultSettings>>(STORAGE_KEYS.settings);
    return {
      idleTimeoutMs:
        typeof stored?.idleTimeoutMs === 'number'
          ? stored.idleTimeoutMs
          : DEFAULT_SETTINGS.idleTimeoutMs,
      clipboardClearMs:
        typeof stored?.clipboardClearMs === 'number'
          ? stored.clipboardClearMs
          : DEFAULT_SETTINGS.clipboardClearMs,
      generator: {
        ...DEFAULT_SETTINGS.generator,
        ...(stored?.generator ?? {}),
      },
    };
  }

  async saveSettings(settings: VaultSettings): Promise<void> {
    await this.store.set(STORAGE_KEYS.settings, settings);
  }

  async getLockout(): Promise<LockoutState> {
    return this.readLockout();
  }

  syncState(): SyncState {
    return {
      offline: this.offline,
      lastSyncedAt: this.lastSyncedAt,
      unreadable: this.unreadable,
      pending: this.pending.length,
      error: this.lastError,
      errorCode: this.lastErrorCode,
    };
  }

  private snapshot(): UnlockResult {
    return {
      entries: this.list(),
      offline: this.offline,
      unreadable: this.unreadable,
      schemaVersion: this.schemaVersion,
      pending: this.pending.length,
    };
  }

  private readMeta(values: string[][]): {
    entries: ParsedMetaRow[];
    map: Map<string, string>;
    schemaVersion: number;
    activeKeyId: string;
    keyMeta: VaultKeyMeta;
  } {
    const entries = parseMetaRows(values);
    const map = metaToMap(entries);
    const parsedSchema = Number.parseInt(map.get('schema_version') ?? '1', 10);
    const schemaVersion = Number.isFinite(parsedSchema) && parsedSchema > 0 ? parsedSchema : 1;
    if (schemaVersion > SUPPORTED_SCHEMA_VERSION) {
      throw new SchemaVersionError(schemaVersion, SUPPORTED_SCHEMA_VERSION);
    }
    const activeKeyId = map.get('active_key')?.trim();
    if (!activeKeyId) throw new VaultCorruptError('The meta tab has no active_key.');
    const keyMeta = parseKeyMeta(map.get(`key.${activeKeyId}`));
    if (!keyMeta) {
      throw new VaultCorruptError('The active vault key entry is missing or malformed.');
    }
    return { entries, map, schemaVersion, activeKeyId, keyMeta };
  }

  private async decryptRows(values: string[][]): Promise<void> {
    this.entries = new Map();
    this.rawRows = [];
    this.rowIndex = new Map();
    this.unreadable = 0;
    const seen = new Set<string>();

    for (const parsed of parseVaultRows(values)) {
      const raw = parsed.row;
      if (seen.has(raw.id)) {
        this.unreadable += 1;
        continue;
      }
      seen.add(raw.id);
      this.rawRows.push(raw);
      this.rowIndex.set(raw.id, parsed.rowIndex);

      const key = this.keys.get(raw.key_id);
      if (!key) {
        this.unreadable += 1;
        continue;
      }
      try {
        const record = await this.crypto.decryptRecord(
          key,
          raw.data,
          recordAad(this.schemaVersion, raw.id, raw.version),
        );
        this.entries.set(raw.id, {
          id: raw.id,
          version: raw.version,
          updatedAt: raw.updated_at,
          record,
          pending: false,
        });
      } catch {
        this.unreadable += 1;
      }
    }
  }

  private async overlayPending(): Promise<void> {
    for (const pending of this.pending) {
      if (pending.op === 'delete') {
        this.entries.delete(pending.id);
        this.rawRows = this.rawRows.filter((row) => row.id !== pending.id);
        this.rowIndex.delete(pending.id);
        continue;
      }

      const key = this.keys.get(pending.row.key_id);
      if (!key) {
        this.unreadable += 1;
        continue;
      }
      try {
        const record = await this.crypto.decryptRecord(
          key,
          pending.row.data,
          recordAad(this.schemaVersion, pending.row.id, pending.row.version),
        );
        this.entries.set(pending.id, {
          id: pending.id,
          version: pending.row.version,
          updatedAt: pending.row.updated_at,
          record,
          pending: true,
        });
        const position = this.rawRows.findIndex((row) => row.id === pending.id);
        if (position >= 0) this.rawRows[position] = pending.row;
        else this.rawRows.push(pending.row);
        if (pending.op === 'create' && this.loadedFromCache) {
          this.rowIndex.delete(pending.id);
        }
      } catch {
        this.unreadable += 1;
      }
    }
  }

  private async reloadAll(): Promise<void> {
    const [metaValues, rowValues] = await Promise.all([
      this.sheets.readRows(this.config.spreadsheetId, 'meta!A2:B'),
      this.sheets.readRows(this.config.spreadsheetId, 'vault!A2:E'),
    ]);
    const meta = this.readMeta(metaValues);
    if (this.keyId && meta.activeKeyId !== this.keyId) {
      throw new VaultCorruptError(
        'The sheet was unlocked with a different vault key elsewhere. Lock and unlock again.',
      );
    }
    this.schemaVersion = meta.schemaVersion;
    this.metaEntries = meta.entries;
    await this.decryptRows(rowValues);
    await this.overlayPending();
    this.offline = false;
    this.loadedFromCache = false;
    this.lastSyncedAt = this.now();
    this.lastError = null;
    this.lastErrorCode = null;
    await this.persist();
  }

  private async reloadRows(): Promise<void> {
    const values = await this.sheets.readRows(this.config.spreadsheetId, 'vault!A2:E');
    await this.decryptRows(values);
    await this.overlayPending();
    this.lastSyncedAt = this.now();
    await this.persist();
  }

  private async flushPendingInternal(): Promise<FlushResult> {
    if (this.pending.length === 0) {
      return { flushed: 0, remaining: 0, error: null };
    }

    if (this.offline || this.loadedFromCache) {
      try {
        await this.reloadAll();
      } catch (error) {
        this.setError(error);
        return { flushed: 0, remaining: this.pending.length, error: this.lastError };
      }
    }

    let flushed = 0;
    const queue = [...this.pending];

    for (const pending of queue) {
      try {
        if (pending.op === 'create') {
          if (this.rowIndex.has(pending.id)) {
            await this.removePending(pending);
            flushed += 1;
            continue;
          }
          const result = await this.sheets.appendRow(
            this.config.spreadsheetId,
            'vault!A:E',
            rawRowToValues(pending.row),
          );
          if (result.rowIndex) this.rowIndex.set(pending.id, result.rowIndex);
          const entry = this.entries.get(pending.id);
          if (entry) entry.pending = false;
          await this.removePending(pending);
          flushed += 1;
          this.lastSyncedAt = this.now();
          continue;
        }

        if (pending.op === 'update') {
          let index = this.rowIndex.get(pending.id);
          if (!index) {
            await this.reloadRows();
            index = this.rowIndex.get(pending.id);
          }
          if (!index) {
            throw new ConflictError(pending.id, pending.version - 1, null);
          }
          const remote = await this.sheets.getRow(
            this.config.spreadsheetId,
            'vault',
            index,
          );
          const remoteVersion = parseVersion(remote);
          if (remoteVersion === pending.version) {
            const entry = this.entries.get(pending.id);
            if (entry) entry.pending = false;
            await this.removePending(pending);
            flushed += 1;
            continue;
          }
          if (remoteVersion !== pending.version - 1) {
            throw new ConflictError(pending.id, pending.version - 1, remoteVersion);
          }
          await this.sheets.updateRow(
            this.config.spreadsheetId,
            `vault!A${index}:E${index}`,
            rawRowToValues(pending.row),
          );
          const entry = this.entries.get(pending.id);
          if (entry) entry.pending = false;
          await this.removePending(pending);
          flushed += 1;
          this.lastSyncedAt = this.now();
          continue;
        }

        let index = this.rowIndex.get(pending.id);
        if (!index) {
          await this.reloadRows();
          index = this.rowIndex.get(pending.id);
        }
        if (!index) {
          await this.removePending(pending);
          flushed += 1;
          continue;
        }
        const remote = await this.sheets.getRow(this.config.spreadsheetId, 'vault', index);
        const remoteVersion = parseVersion(remote);
        if (remoteVersion === null) {
          await this.removePending(pending);
          flushed += 1;
          continue;
        }
        if (remoteVersion !== pending.version) {
          throw new ConflictError(pending.id, pending.version, remoteVersion);
        }
        await this.sheets.deleteRow(this.config.spreadsheetId, this.config.vaultSheetId, index);
        await this.removePending(pending);
        flushed += 1;
        this.lastSyncedAt = this.now();
        try {
          await this.reloadRows();
        } catch (error) {
          this.setError(error);
          return { flushed, remaining: this.pending.length, error: this.lastError };
        }
      } catch (error) {
        this.setError(error);
        await this.persistPending();
        return { flushed, remaining: this.pending.length, error: this.lastError };
      }
    }

    this.lastError = null;
    this.lastErrorCode = null;
    await this.persist();
    return { flushed, remaining: this.pending.length, error: null };
  }

  private async assertCurrentVersion(id: string, index: number, expected: number): Promise<void> {
    const remote = await this.sheets.getRow(this.config.spreadsheetId, 'vault', index);
    const version = parseVersion(remote);
    if (version !== expected) {
      throw new ConflictError(id, expected, version);
    }
  }

  private async queueUpsert(raw: RawVaultRow, op: 'create' | 'update'): Promise<void> {
    this.pending = this.pending.filter((pending) => pending.id !== raw.id);
    this.pending.push({ op, id: raw.id, version: raw.version, row: raw });
    await this.persistPending();
  }

  private async removePending(pending: {
    op: PendingWrite['op'];
    id: string;
    version: number;
  }): Promise<void> {
    this.pending = this.pending.filter(
      (candidate) =>
        !(
          candidate.id === pending.id &&
          candidate.version === pending.version &&
          candidate.op === pending.op
        ),
    );
    await this.persistPending();
  }

  private async persist(): Promise<void> {
    await Promise.all([
      this.store.set<CachedRows>(STORAGE_KEYS.cacheRows, {
        rows: this.rawRows.map((row) => ({ ...row })),
        fetchedAt: this.lastSyncedAt ?? this.now(),
      }),
      this.store.set<CachedMeta>(STORAGE_KEYS.cacheMeta, {
        rows: this.metaEntries.map((row) => [row.key, row.value]),
        fetchedAt: this.lastSyncedAt ?? this.now(),
      }),
      this.persistPending(),
    ]);
  }

  private async persistPending(): Promise<void> {
    await this.store.set(STORAGE_KEYS.pending, this.pending);
  }

  private async readLockout(): Promise<LockoutState> {
    const stored = await this.store.get<Partial<LockoutState>>(STORAGE_KEYS.lockout);
    if (!stored || typeof stored.fails !== 'number' || typeof stored.lockedUntil !== 'number') {
      return { fails: 0, lockedUntil: 0 };
    }
    return { fails: stored.fails, lockedUntil: stored.lockedUntil };
  }

  private async resetLockout(): Promise<void> {
    await this.store.set(STORAGE_KEYS.lockout, { fails: 0, lockedUntil: 0 });
  }

  private async buildWrongPassphraseError(): Promise<WrongPassphraseError> {
    const state = await this.readLockout();
    const fails = state.fails + 1;
    let lockedUntil = 0;
    if (fails >= LOCKOUT_THRESHOLD) {
      const delay = Math.min(
        MAX_LOCKOUT_MS,
        30_000 * 2 ** (fails - LOCKOUT_THRESHOLD),
      );
      lockedUntil = this.now() + delay;
    }
    await this.store.set(STORAGE_KEYS.lockout, { fails, lockedUntil });
    const remainingAttempts = Math.max(0, LOCKOUT_THRESHOLD - fails);
    return new WrongPassphraseError(fails, remainingAttempts, lockedUntil || null);
  }

  private setError(error: unknown): void {
    this.lastError = messageOf(error);
    this.lastErrorCode = codeOf(error);
  }

  private clearErrorIfSynced(): void {
    if (this.pending.length > 0) return;
    this.lastError = null;
    this.lastErrorCode = null;
  }

  /** Best-effort retry of the write-ahead queue before a new local change. */
  private async retryPendingBeforeWrite(): Promise<void> {
    if (this.offline || this.pending.length === 0) return;
    await this.flushPendingInternal();
  }

  private requireUnlocked(): void {
    if (!this.key) throw new NotUnlockedError();
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new NotUnlockedError();
    return this.key;
  }

  private requireKeyId(): string {
    if (!this.keyId) throw new NotUnlockedError();
    return this.keyId;
  }

  private async replaceWithExport(data: VaultExport): Promise<ImportResult> {
    const metaSheetValues = await this.sheets.readRows(this.config.spreadsheetId, 'meta!A2:B');
    const vaultRows = await this.sheets.readRows(this.config.spreadsheetId, 'vault!A2:E');
    const spreadsheet = await this.sheets.getSpreadsheetMeta(this.config.spreadsheetId);
    const metaSheet = spreadsheet.sheets.find((sheet) => sheet.title === 'meta');
    if (!metaSheet) throw new VaultCorruptError('The meta tab is missing.');

    if (vaultRows.length > 0) {
      await this.sheets.deleteRows(
        this.config.spreadsheetId,
        this.config.vaultSheetId,
        1,
        1 + vaultRows.length,
      );
    }
    if (metaSheetValues.length > 0) {
      await this.sheets.deleteRows(
        this.config.spreadsheetId,
        metaSheet.sheetId,
        1,
        1 + metaSheetValues.length,
      );
    }

    const ranges = [];
    if (data.meta.length > 0) {
      ranges.push({
        range: `meta!A2:B${1 + data.meta.length}`,
        values: data.meta.map((row) => [row.key, row.value]),
      });
    }
    if (data.rows.length > 0) {
      ranges.push({
        range: `vault!A2:E${1 + data.rows.length}`,
        values: data.rows.map(rawRowToValues),
      });
    }
    if (ranges.length > 0) {
      await this.sheets.batchWrite(this.config.spreadsheetId, ranges);
    }

    const metaMap = new Map(data.meta.map((row) => [row.key, row.value]));
    const schema = Number.parseInt(metaMap.get('schema_version') ?? '1', 10) || 1;
    this.metaEntries = data.meta.map((row, index) => ({
      key: row.key,
      value: row.value,
      rowIndex: index + 2,
    }));
    this.schemaVersion = schema;
    this.rawRows = data.rows.map((row) => ({ ...row }));
    this.rowIndex = indexRows(
      data.rows.map((row, index) => ({
        row: { ...row },
        rowIndex: index + 2,
      })),
    );
    this.entries.clear();
    this.keys.clear();
    this.key = null;
    this.keyId = null;
    this.pending = [];
    this.offline = false;
    this.loadedFromCache = false;
    this.lastSyncedAt = this.now();
    await this.persist();
    this.lock();
    return { mode: 'replace', imported: data.rows.length, locked: true };
  }

  private async mergeExport(data: VaultExport): Promise<ImportResult> {
    const flush = await this.flushPendingInternal();
    if (flush.remaining > 0) {
      throw new ImportError('Sync local changes before importing a backup.');
    }
    await this.reloadAll();

    const localMeta = metaToMap(this.metaEntries);
    for (const row of data.rows) {
      if (!KEY_ID_PATTERN.test(row.key_id)) {
        throw new ImportError('A backup row has an invalid key id.');
      }
      if (row.key_id !== this.requireKeyId()) {
        throw new ImportError(
          'This backup was encrypted with a different vault key. Use Replace, then unlock with the backup passphrase.',
        );
      }
      const importedKey = parseKeyMeta(
        data.meta.find((entry) => entry.key === `key.${row.key_id}`)?.value,
      );
      const localKey = parseKeyMeta(localMeta.get(`key.${row.key_id}`));
      if (!importedKey || !localKey) {
        throw new ImportError('The backup is missing its key entry.');
      }
      if (importedKey.salt !== localKey.salt || importedKey.vault_check !== localKey.vault_check) {
        throw new ImportError(
          'This backup was encrypted with a different vault key. Use Replace instead.',
        );
      }
    }

    const updates: { index: number; raw: RawVaultRow }[] = [];
    const creates: RawVaultRow[] = [];
    const accepted: RawVaultRow[] = [];

    for (const row of data.rows) {
      const localRaw = this.rawRows.find((candidate) => candidate.id === row.id);
      if (localRaw) {
        if (row.version <= localRaw.version) continue;
        const index = this.rowIndex.get(row.id);
        if (!index) throw new VaultCorruptError('A row index is missing during import.');
        updates.push({ index, raw: row });
        accepted.push(row);
      } else {
        creates.push(row);
        accepted.push(row);
      }
    }

    // Verify every accepted row decrypts before writing anything.
    for (const row of accepted) {
      try {
        await this.crypto.decryptRecord(
          this.requireKey(),
          row.data,
          recordAad(this.schemaVersion, row.id, row.version),
        );
      } catch {
        throw new ImportError('A backup row could not be decrypted with this vault key.');
      }
    }

    if (updates.length > 0) {
      await this.sheets.batchWrite(
        this.config.spreadsheetId,
        updates.map((item) => ({
          range: `vault!A${item.index}:E${item.index}`,
          values: [rawRowToValues(item.raw)],
        })),
      );
    }

    if (creates.length > 0) {
      const result = await this.sheets.appendRows(
        this.config.spreadsheetId,
        'vault!A:E',
        creates.map(rawRowToValues),
      );
      const start = result.rowIndex;
      if (start) {
        creates.forEach((row, offset) => this.rowIndex.set(row.id, start + offset));
      }
    }

    for (const item of updates) {
      const position = this.rawRows.findIndex((row) => row.id === item.raw.id);
      if (position >= 0) this.rawRows[position] = item.raw;
    }
    for (const row of creates) {
      this.rawRows.push(row);
    }
    for (const row of accepted) {
      const record = await this.crypto.decryptRecord(
        this.requireKey(),
        row.data,
        recordAad(this.schemaVersion, row.id, row.version),
      );
      this.entries.set(row.id, {
        id: row.id,
        version: row.version,
        updatedAt: row.updated_at,
        record,
      });
    }

    this.lastSyncedAt = this.now();
    await this.persist();
    return { mode: 'merge', imported: accepted.length, locked: false };
  }
}

export async function disconnectLocal(store: KeyValueStore): Promise<void> {
  await store.clear();
}

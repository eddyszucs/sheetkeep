import { describe, expect, it } from 'vitest';
import {
  ConflictError,
  ImportError,
  LockoutError,
  SchemaVersionError,
  WrongPassphraseError,
} from '../src/errors.js';
import { VaultRepository } from '../src/vault/repository.js';
import { inspectExport } from '../src/vault/export.js';
import { exportCiphertextReadOnly } from '../src/vault/read-only-export.js';
import { STORAGE_KEYS, type PendingWrite, type VaultExport } from '../src/vault/types.js';
import { makeLockedFixture, makeUnlockedFixture, TEST_PASSPHRASE } from './helpers/fixture.js';
import type { FakeSheets } from './helpers/fake-sheets.js';

function metaMap(sheets: FakeSheets): Map<string, string> {
  return new Map(
    sheets
      .rows('meta')
      .slice(1)
      .map((row) => [row[0] ?? '', row[1] ?? ''] as [string, string]),
  );
}

function activeKeyId(sheets: FakeSheets): string {
  return metaMap(sheets).get('active_key') ?? '';
}

describe('VaultRepository CRUD', () => {
  it('adds an entry, writes ciphertext to the sheet and stores no plaintext', async () => {
    const { repo, sheets, store } = await makeUnlockedFixture();
    const entry = await repo.add({
      site: 'example.com',
      email: 'ada@example.com',
      username: '',
      password: 'P@ssw0rd-marker',
      comment: 'personal',
    });

    expect(entry.pending).toBe(false);
    expect(entry.version).toBe(1);
    expect(entry.record.password).toBe('P@ssw0rd-marker');
    const rows = sheets.rows('vault');
    expect(rows).toHaveLength(2);
    expect(rows[1]![0]).toBe(entry.id);
    expect(rows[1]![1]).toBe('1');
    expect(rows[1]![3]).not.toContain('P@ssw0rd-marker');
    expect(rows[1]![4]).toMatch(/^[0-9a-f]{8}$/);
    expect(store.dump()).not.toContain('P@ssw0rd-marker');
    expect(store.dump()).not.toContain(TEST_PASSPHRASE);
    expect(repo.syncState().pending).toBe(0);
  });

  it('updates an entry with a new version and a new IV', async () => {
    const { repo, sheets, store, clock } = await makeUnlockedFixture();
    const entry = await repo.add({
      site: 'example.com',
      email: 'ada@example.com',
      username: '',
      password: 'first-marker',
      comment: '',
    });
    const firstCell = sheets.rows('vault')[1]![3];
    clock.advance();
    const updated = await repo.update(entry.id, {
      ...entry.record,
      password: 'second-marker',
    });

    expect(updated.version).toBe(2);
    expect(updated.record.password).toBe('second-marker');
    const row = sheets.rows('vault')[1]!;
    expect(row[1]).toBe('2');
    expect(row[3]).not.toBe(firstCell);
    expect(store.dump()).not.toContain('second-marker');
    expect(repo.getEntry(entry.id)?.record.password).toBe('second-marker');
  });

  it('refuses a stale update, then allows a confirmed overwrite', async () => {
    const { repo, sheets } = await makeUnlockedFixture();
    const entry = await repo.add({
      site: 'example.com',
      email: 'ada@example.com',
      username: '',
      password: 'first-marker',
      comment: '',
    });
    sheets.rows('vault')[1]![1] = '9';

    await expect(
      repo.update(entry.id, { ...entry.record, password: 'second-marker' }),
    ).rejects.toBeInstanceOf(ConflictError);

    const forced = await repo.update(
      entry.id,
      { ...entry.record, password: 'second-marker' },
      { force: true, baseVersion: 9 },
    );
    expect(forced.version).toBe(10);
    expect(sheets.rows('vault')[1]![1]).toBe('10');
  });

  it('deletes a row from the sheet', async () => {
    const { repo, sheets } = await makeUnlockedFixture();
    const entry = await repo.add({
      site: 'example.com',
      email: 'ada@example.com',
      username: '',
      password: 'delete-marker',
      comment: '',
    });
    await repo.remove(entry.id);
    expect(sheets.rows('vault')).toHaveLength(1);
    expect(repo.getEntry(entry.id)).toBeUndefined();
    expect(repo.syncState().pending).toBe(0);
  });

  it('sorts by site and searches every text field case-insensitively', async () => {
    const { repo } = await makeUnlockedFixture();
    await repo.add({
      site: 'Zeta',
      email: 'ada@example.com',
      username: '',
      password: 'one-marker',
      comment: 'Work note',
    });
    await repo.add({
      site: 'alpha',
      email: '',
      username: 'Handle',
      password: 'two-marker',
      comment: '',
    });
    await repo.add({
      site: 'Beta',
      email: 'b@example.com',
      username: '',
      password: 'three-marker',
      comment: 'Finance',
    });

    expect(repo.list().map((entry) => entry.record.site)).toEqual(['alpha', 'Beta', 'Zeta']);
    expect(repo.search('ADA')).toHaveLength(1);
    expect(repo.search('handle')).toHaveLength(1);
    expect(repo.search('WORK')).toHaveLength(1);
    expect(repo.search('finance')).toHaveLength(1);
    expect(repo.search('')).toHaveLength(3);
  });

  it('locks, clears memory, and unlocks the same entries again', async () => {
    const { repo } = await makeUnlockedFixture();
    const first = await repo.add({
      site: 'one.example',
      email: 'a@example.com',
      username: '',
      password: 'one-marker',
      comment: '',
    });
    const second = await repo.add({
      site: 'two.example',
      email: 'b@example.com',
      username: '',
      password: 'two-marker',
      comment: '',
    });

    repo.lock();
    expect(repo.isUnlocked()).toBe(false);
    expect(repo.list()).toHaveLength(0);

    await repo.unlock(TEST_PASSPHRASE);
    expect(repo.list().map((entry) => entry.id).sort()).toEqual([first.id, second.id].sort());
  });
});

describe('VaultRepository lockout and offline behaviour', () => {
  it('counts wrong passphrases and locks out after five', async () => {
    const { repo, clock } = await makeLockedFixture();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expect(repo.unlock('wrong passphrase')).rejects.toBeInstanceOf(
        WrongPassphraseError,
      );
    }
    const fifth = await repo.unlock('wrong passphrase').catch((error: unknown) => error);
    expect(fifth).toBeInstanceOf(WrongPassphraseError);
    expect((fifth as WrongPassphraseError).lockedUntil).not.toBeNull();

    await expect(repo.unlock('wrong passphrase')).rejects.toBeInstanceOf(LockoutError);
    await expect(repo.unlock(TEST_PASSPHRASE)).rejects.toBeInstanceOf(LockoutError);

    clock.advance(31_000);
    await expect(repo.unlock(TEST_PASSPHRASE)).resolves.toBeTruthy();
  });

  it('unlocks against the cache offline and flushes pending writes when online', async () => {
    const { repo, sheets, store } = await makeUnlockedFixture();
    const online = await repo.add({
      site: 'online.example',
      email: 'a@example.com',
      username: '',
      password: 'online-marker',
      comment: '',
    });
    repo.lock();

    sheets.offline = true;
    const unlocked = await repo.unlock(TEST_PASSPHRASE);
    expect(unlocked.offline).toBe(true);
    expect(unlocked.entries.map((entry) => entry.id)).toEqual([online.id]);

    const pendingEntry = await repo.add({
      site: 'offline.example',
      email: 'b@example.com',
      username: '',
      password: 'offline-marker',
      comment: '',
    });
    expect(pendingEntry.pending).toBe(true);
    await expect(store.get<PendingWrite[]>(STORAGE_KEYS.pending)).resolves.toHaveLength(1);
    expect(sheets.rows('vault')).toHaveLength(2);

    sheets.offline = false;
    const flush = await repo.flushPending();
    expect(flush.error).toBeNull();
    expect(flush.remaining).toBe(0);
    expect(sheets.rows('vault')).toHaveLength(3);
    expect(repo.getEntry(pendingEntry.id)?.pending).toBe(false);
  });

  it('retries a pending write before the next change', async () => {
    const { repo, sheets } = await makeUnlockedFixture();
    sheets.offline = true;
    const first = await repo.add({
      site: 'first.example',
      email: 'a@example.com',
      username: '',
      password: 'first-marker',
      comment: '',
    });
    expect(first.pending).toBe(true);
    expect(repo.syncState().pending).toBe(1);

    sheets.offline = false;
    const second = await repo.add({
      site: 'second.example',
      email: 'b@example.com',
      username: '',
      password: 'second-marker',
      comment: '',
    });
    expect(second.pending).toBe(false);
    expect(repo.syncState().pending).toBe(0);
    expect(repo.syncState().error).toBeNull();
    expect(sheets.rows('vault')).toHaveLength(3);
    expect(repo.getEntry(first.id)?.pending).toBe(false);
  });

  it('replays a pending write after a lock and a fresh unlock', async () => {
    const { repo, sheets } = await makeUnlockedFixture();
    sheets.offline = true;
    const pendingEntry = await repo.add({
      site: 'later.example',
      email: 'b@example.com',
      username: '',
      password: 'later-marker',
      comment: '',
    });
    expect(pendingEntry.pending).toBe(true);
    repo.lock();
    sheets.offline = false;

    const result = await repo.unlock(TEST_PASSPHRASE);
    expect(result.pending).toBe(0);
    expect(result.entries.map((entry) => entry.id)).toContain(pendingEntry.id);
    expect(sheets.rows('vault')).toHaveLength(2);
  });

  it('reports an unreadable row without failing the unlock', async () => {
    const { repo, sheets } = await makeUnlockedFixture();
    await repo.add({
      site: 'good.example',
      email: 'a@example.com',
      username: '',
      password: 'good-marker',
      comment: '',
    });
    const keyId = activeKeyId(sheets);
    sheets.rows('vault').push(['bad-row', '1', new Date().toISOString(), '!!!', keyId]);
    repo.lock();

    const result = await repo.unlock(TEST_PASSPHRASE);
    expect(result.unreadable).toBe(1);
    expect(result.entries).toHaveLength(1);
  });

  it('refuses a newer schema version but can still export the ciphertext', async () => {
    const { repo, sheets, store, config } = await makeLockedFixture();
    const schemaRow = sheets.rows('meta')[1]!;
    schemaRow[1] = '99';
    await expect(repo.unlock(TEST_PASSPHRASE)).rejects.toBeInstanceOf(SchemaVersionError);

    const backup = await exportCiphertextReadOnly({ sheets, store, config });
    expect(backup.format).toBe('sheetkeep-export');
    expect(backup.meta.find((row) => row.key === 'schema_version')?.value).toBe('99');
    expect(backup.rows).toEqual([]);
  });
});

describe('VaultRepository sync and passphrase', () => {
  it('refreshes entries written by a second client', async () => {
    const { repo, sheets, store, config, clock } = await makeUnlockedFixture();
    let counter = 100;
    const second = new VaultRepository({
      sheets,
      store,
      config,
      now: clock.now,
      uuid: () => {
        counter += 1;
        return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
      },
    });
    await second.unlock(TEST_PASSPHRASE);
    const entry = await second.add({
      site: 'second.example',
      email: 'second@example.com',
      username: '',
      password: 'second-marker',
      comment: '',
    });

    await repo.refresh();
    expect(repo.getEntry(entry.id)?.record.site).toBe('second.example');
  });

  it('changes the passphrase, re-encrypts every row and removes the old key', async () => {
    const { repo, sheets, clock } = await makeUnlockedFixture();
    const first = await repo.add({
      site: 'one.example',
      email: 'a@example.com',
      username: '',
      password: 'one-marker',
      comment: '',
    });
    await repo.add({
      site: 'two.example',
      email: 'b@example.com',
      username: '',
      password: 'two-marker',
      comment: '',
    });
    const oldKeyId = activeKeyId(sheets);
    clock.advance();
    const newPassphrase = 'new passphrase 12345';
    await repo.changePassphrase(TEST_PASSPHRASE, newPassphrase);

    const newKeyId = activeKeyId(sheets);
    expect(newKeyId).not.toBe(oldKeyId);
    expect(metaMap(sheets).has(`key.${oldKeyId}`)).toBe(false);
    expect(metaMap(sheets).has(`key.${newKeyId}`)).toBe(true);
    for (const row of sheets.rows('vault').slice(1)) {
      expect(row[4]).toBe(newKeyId);
    }

    repo.lock();
    await expect(repo.unlock(TEST_PASSPHRASE)).rejects.toBeInstanceOf(WrongPassphraseError);
    await repo.unlock(newPassphrase);
    expect(repo.getEntry(first.id)?.record.password).toBe('one-marker');
  });
});

describe('VaultRepository export and import', () => {
  it('exports ciphertext only and replaces another vault from the backup', async () => {
    const source = await makeUnlockedFixture();
    const first = await source.repo.add({
      site: 'source.example',
      email: 'a@example.com',
      username: '',
      password: 'source-marker',
      comment: '',
    });
    await source.repo.add({
      site: 'second.example',
      email: 'b@example.com',
      username: '',
      password: 'second-marker',
      comment: '',
    });
    const backup = await source.repo.exportVault();
    expect(backup.rows).toHaveLength(2);
    expect(JSON.stringify(backup)).not.toContain('source-marker');
    expect(inspectExport(backup).rows).toHaveLength(2);

    const target = await makeUnlockedFixture({ passphrase: 'another passphrase 123' });
    const imported = await target.repo.importVault(backup, 'replace');
    expect(imported).toEqual({ mode: 'replace', imported: 2, locked: true });
    expect(target.repo.isUnlocked()).toBe(false);

    await target.repo.unlock(TEST_PASSPHRASE);
    expect(target.repo.list()).toHaveLength(2);
    expect(target.repo.getEntry(first.id)?.record.site).toBe('source.example');
  });

  it('merges a backup by id and restores a row deleted after the export', async () => {
    const { repo } = await makeUnlockedFixture();
    const first = await repo.add({
      site: 'first.example',
      email: 'a@example.com',
      username: '',
      password: 'first-marker',
      comment: '',
    });
    const second = await repo.add({
      site: 'second.example',
      email: 'b@example.com',
      username: '',
      password: 'second-marker',
      comment: '',
    });
    const backup = await repo.exportVault();
    await repo.remove(second.id);
    expect(repo.list()).toHaveLength(1);

    const result = await repo.importVault(backup, 'merge');
    expect(result).toEqual({ mode: 'merge', imported: 1, locked: false });
    expect(repo.list()).toHaveLength(2);
    expect(repo.getEntry(first.id)).toBeDefined();
    expect(repo.getEntry(second.id)).toBeDefined();
  });

  it('rejects a merge from a backup encrypted with another key', async () => {
    const source = await makeUnlockedFixture();
    await source.repo.add({
      site: 'source.example',
      email: 'a@example.com',
      username: '',
      password: 'source-marker',
      comment: '',
    });
    const backup: VaultExport = await source.repo.exportVault();
    const target = await makeUnlockedFixture({ passphrase: 'another passphrase 123' });
    await expect(target.repo.importVault(backup, 'merge')).rejects.toBeInstanceOf(ImportError);
  });

  it('rejects malformed backups', () => {
    expect(() => inspectExport({})).toThrow(ImportError);
    expect(() => inspectExport({ format: 'sheetkeep-export', formatVersion: 2 })).toThrow(
      ImportError,
    );
  });

  it('rejects a backup that references a missing key entry', async () => {
    const { repo } = await makeUnlockedFixture();
    await repo.add({
      site: 'source.example',
      email: 'a@example.com',
      username: '',
      password: 'source-marker',
      comment: '',
    });
    const backup = await repo.exportVault();
    backup.meta = backup.meta.filter((row) => !row.key.startsWith('key.'));
    expect(() => inspectExport(backup)).toThrow(ImportError);
  });
});

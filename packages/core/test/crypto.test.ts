import { describe, expect, it } from 'vitest';
import vectors from './vectors/vault-vectors.json';
import { base64ToBytes, bytesToBase64 } from '../src/crypto/base64.js';
import {
  VaultCrypto,
  VAULT_CHECK_AAD,
  VAULT_CHECK_PLAINTEXT,
} from '../src/crypto/vault-crypto.js';
import type { KdfParams, VaultRecord } from '../src/crypto/types.js';

const RECORD: VaultRecord = {
  site: 'example.com',
  email: 'ada@example.com',
  username: '',
  password: 'not-the-real-password',
  comment: 'note',
};

const PARAMS: KdfParams = { algo: 'PBKDF2-SHA256', iterations: 1_000 };
const AAD = '1|00000000-0000-4000-8000-000000000001|1';

async function makeKey(passphrase = 'correct horse battery staple') {
  const salt = VaultCrypto.randomBytes(16);
  return VaultCrypto.deriveVaultKey(passphrase, salt, PARAMS);
}

describe('VaultCrypto', () => {
  it('round-trips a record', async () => {
    const key = await makeKey();
    const cell = await VaultCrypto.encryptRecord(key, RECORD, AAD);
    expect(cell).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    await expect(VaultCrypto.decryptRecord(key, cell, AAD)).resolves.toEqual(RECORD);
  });

  it('uses a fresh IV on every encryption', async () => {
    const key = await makeKey();
    const first = await VaultCrypto.encryptRecord(key, RECORD, AAD);
    const second = await VaultCrypto.encryptRecord(key, RECORD, AAD);
    expect(first).not.toEqual(second);
  });

  it('rejects a flipped ciphertext byte', async () => {
    const key = await makeKey();
    const bytes = base64ToBytes(await VaultCrypto.encryptRecord(key, RECORD, AAD));
    bytes[bytes.length - 1]! ^= 1;
    await expect(
      VaultCrypto.decryptRecord(key, bytesToBase64(bytes), AAD),
    ).rejects.toThrow();
  });

  it('rejects a flipped IV byte', async () => {
    const key = await makeKey();
    const bytes = base64ToBytes(await VaultCrypto.encryptRecord(key, RECORD, AAD));
    bytes[0]! ^= 1;
    await expect(
      VaultCrypto.decryptRecord(key, bytesToBase64(bytes), AAD),
    ).rejects.toThrow();
  });

  it('rejects a different AAD, id or version', async () => {
    const key = await makeKey();
    const cell = await VaultCrypto.encryptRecord(key, RECORD, AAD);
    await expect(
      VaultCrypto.decryptRecord(key, cell, '1|another-id|1'),
    ).rejects.toThrow();
    await expect(
      VaultCrypto.decryptRecord(key, cell, '1|00000000-0000-4000-8000-000000000001|2'),
    ).rejects.toThrow();
    await expect(
      VaultCrypto.decryptRecord(key, cell, '2|00000000-0000-4000-8000-000000000001|1'),
    ).rejects.toThrow();
  });

  it('rejects the wrong key', async () => {
    const key = await makeKey();
    const other = await makeKey('a different passphrase');
    const cell = await VaultCrypto.encryptRecord(key, RECORD, AAD);
    await expect(VaultCrypto.decryptRecord(other, cell, AAD)).rejects.toThrow();
  });

  it('derives the same key from the same salt', async () => {
    const salt = VaultCrypto.randomBytes(16);
    const first = await VaultCrypto.deriveVaultKey('same passphrase', salt, PARAMS);
    const second = await VaultCrypto.deriveVaultKey('same passphrase', salt, PARAMS);
    const cell = await VaultCrypto.encryptRecord(first, RECORD, AAD);
    await expect(VaultCrypto.decryptRecord(second, cell, AAD)).resolves.toEqual(RECORD);
  });

  it('creates and verifies a vault check', async () => {
    const key = await makeKey();
    const check = await VaultCrypto.makeVaultCheck(key);
    await expect(VaultCrypto.verifyVaultCheck(key, check)).resolves.toBe(true);
    await expect(VaultCrypto.verifyVaultCheck(await makeKey('wrong'), check)).resolves.toBe(
      false,
    );
    const bytes = base64ToBytes(check);
    bytes[bytes.length - 1]! ^= 1;
    await expect(VaultCrypto.verifyVaultCheck(key, bytesToBase64(bytes))).resolves.toBe(false);
  });

  it('produces 8 hex character key ids', () => {
    for (let i = 0; i < 20; i += 1) {
      expect(VaultCrypto.newKeyId()).toMatch(/^[0-9a-f]{8}$/);
    }
  });

  it('encodes standard padded base64', () => {
    expect(bytesToBase64(new Uint8Array([0, 1, 2]))).toBe('AAEC');
    expect(bytesToBase64(new Uint8Array([255]))).toBe('/w==');
    expect(Array.from(base64ToBytes('AAEC'))).toEqual([0, 1, 2]);
  });
});

describe('canonical vectors', () => {
  it('matches the shared KDF, vault check and record vectors byte for byte', async () => {
    const salt = base64ToBytes(vectors.kdf.salt);
    const key = await VaultCrypto.deriveVaultKey(vectors.kdf.passphrase, salt, {
      algo: 'PBKDF2-SHA256',
      iterations: vectors.kdf.iterations,
    });

    await expect(
      VaultCrypto.verifyVaultCheck(key, vectors.vaultCheck.cell),
    ).resolves.toBe(true);

    for (const vector of vectors.records) {
      await expect(
        VaultCrypto.decryptRecord(key, vector.cell, vector.aad),
      ).resolves.toEqual(vector.plaintext);

      const regenerated = await VaultCrypto.encryptRecordWithIv(
        key,
        vector.plaintext,
        vector.aad,
        base64ToBytes(vector.iv),
      );
      expect(regenerated).toBe(vector.cell);
    }
  });

  it('rejects a tampered canonical cell', async () => {
    const salt = base64ToBytes(vectors.kdf.salt);
    const key = await VaultCrypto.deriveVaultKey(vectors.kdf.passphrase, salt, {
      algo: 'PBKDF2-SHA256',
      iterations: vectors.kdf.iterations,
    });
    const bytes = base64ToBytes(vectors.tamper.cell);
    bytes[bytes.length - 2]! ^= 4;
    const record = vectors.records[0]!;
    await expect(
      VaultCrypto.decryptRecord(key, bytesToBase64(bytes), record.aad),
    ).rejects.toThrow();
  });

  it('keeps the vault check constants stable', () => {
    expect(vectors.vaultCheck.aad).toBe(VAULT_CHECK_AAD);
    expect(vectors.vaultCheck.plaintext).toBe(VAULT_CHECK_PLAINTEXT);
  });
});

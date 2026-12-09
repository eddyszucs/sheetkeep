import { VaultCorruptError } from '../errors.js';
import { base64ToBytes, bytesToBase64, concatBytes } from './base64.js';
import {
  DEFAULT_KDF_ITERATIONS,
  isVaultRecord,
  type KdfParams,
  type VaultRecord,
} from './types.js';

export const VAULT_CHECK_PLAINTEXT = 'sheetkeep-vault-check-v1';
export const VAULT_CHECK_AAD = 'vault-check';
export const IV_LENGTH = 12;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function asBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

function recordJson(record: VaultRecord): string {
  // Fixed key order and no spaces. The order is part of the shared test vectors.
  return JSON.stringify({
    site: record.site,
    email: record.email,
    username: record.username,
    password: record.password,
    comment: record.comment,
  });
}

async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad: string,
  iv: Uint8Array,
): Promise<string> {
  if (iv.length !== IV_LENGTH) {
    throw new Error(`AES-GCM IV must be ${IV_LENGTH} bytes.`);
  }
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: asBuffer(iv),
      additionalData: asBuffer(encoder.encode(aad)),
      tagLength: 128,
    },
    key,
    asBuffer(plaintext),
  );
  return bytesToBase64(concatBytes(iv, new Uint8Array(ciphertext)));
}

async function decryptBytes(key: CryptoKey, cell: string, aad: string): Promise<Uint8Array> {
  let packed: Uint8Array;
  try {
    packed = base64ToBytes(cell);
  } catch {
    throw new VaultCorruptError('A vault cell is not valid base64.');
  }
  if (packed.length <= IV_LENGTH) {
    throw new VaultCorruptError('A vault cell is too short.');
  }
  const iv = packed.subarray(0, IV_LENGTH);
  const ciphertext = packed.subarray(IV_LENGTH);
  try {
    const plaintext = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: asBuffer(iv),
        additionalData: asBuffer(encoder.encode(aad)),
        tagLength: 128,
      },
      key,
      asBuffer(ciphertext),
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new VaultCorruptError('A vault cell could not be authenticated.');
  }
}

/**
 * All crypto in one place, built on Web Crypto with fixed parameters and byte
 * formats.
 */
export class VaultCrypto {
  static randomBytes(n: number): Uint8Array {
    if (!Number.isInteger(n) || n < 0) {
      throw new Error('Byte count must be a non-negative integer.');
    }
    const bytes = new Uint8Array(n);
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }

  /** 8 hexadecimal characters, used as the key id in `meta` and each row. */
  static newKeyId(): string {
    let id = '';
    for (const byte of VaultCrypto.randomBytes(4)) {
      id += byte.toString(16).padStart(2, '0');
    }
    return id;
  }

  static randomUuid(): string {
    return globalThis.crypto.randomUUID();
  }

  /** Passphrase -> AES-256-GCM vault key. The key is non-extractable. */
  static async deriveVaultKey(
    passphrase: string,
    salt: Uint8Array,
    params: KdfParams,
  ): Promise<CryptoKey> {
    if (params.algo !== 'PBKDF2-SHA256') {
      throw new Error(`Unsupported KDF: ${String(params.algo)}`);
    }
    if (!Number.isInteger(params.iterations) || params.iterations < 1) {
      throw new Error('PBKDF2 iterations must be a positive integer.');
    }
    const baseKey = await globalThis.crypto.subtle.importKey(
      'raw',
      asBuffer(encoder.encode(passphrase)),
      'PBKDF2',
      false,
      ['deriveKey'],
    );
    return globalThis.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: asBuffer(salt),
        iterations: params.iterations,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }

  static async encryptRecord(key: CryptoKey, record: VaultRecord, aad: string): Promise<string> {
    return VaultCrypto.encryptRecordWithIv(key, record, aad, VaultCrypto.randomBytes(IV_LENGTH));
  }

  /**
   * Deterministic-IV variant used only by the shared vectors generator and
   * tests. Production writes must always call `encryptRecord`.
   */
  static async encryptRecordWithIv(
    key: CryptoKey,
    record: VaultRecord,
    aad: string,
    iv: Uint8Array,
  ): Promise<string> {
    return encryptBytes(key, encoder.encode(recordJson(record)), aad, iv);
  }

  static async decryptRecord(key: CryptoKey, cell: string, aad: string): Promise<VaultRecord> {
    const plaintext = await decryptBytes(key, cell, aad);
    let parsed: unknown;
    try {
      parsed = JSON.parse(decoder.decode(plaintext));
    } catch {
      throw new VaultCorruptError('A vault cell did not contain JSON.');
    }
    if (!isVaultRecord(parsed)) {
      throw new VaultCorruptError('A vault cell did not contain the expected record fields.');
    }
    return parsed;
  }

  /** AES-GCM encryption of the fixed vault-check string. */
  static async makeVaultCheck(key: CryptoKey): Promise<string> {
    return encryptBytes(
      key,
      encoder.encode(VAULT_CHECK_PLAINTEXT),
      VAULT_CHECK_AAD,
      VaultCrypto.randomBytes(IV_LENGTH),
    );
  }

  static async verifyVaultCheck(key: CryptoKey, check: string): Promise<boolean> {
    try {
      const plaintext = await decryptBytes(key, check, VAULT_CHECK_AAD);
      const expected = encoder.encode(VAULT_CHECK_PLAINTEXT);
      if (plaintext.length !== expected.length) return false;
      let difference = 0;
      for (let i = 0; i < expected.length; i += 1) {
        difference |= plaintext[i]! ^ expected[i]!;
      }
      return difference === 0;
    } catch {
      return false;
    }
  }

  static defaultKdfParams(): KdfParams {
    return { algo: 'PBKDF2-SHA256', iterations: DEFAULT_KDF_ITERATIONS };
  }
}

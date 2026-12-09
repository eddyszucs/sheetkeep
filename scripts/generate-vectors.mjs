// Generates packages/core/test/vectors/vault-vectors.json.
// Run with `npm run vectors`. The output is committed and used by the tests.
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const encoder = new TextEncoder();

function base64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function concat(...parts) {
  return Buffer.concat(parts.map((part) => Buffer.from(part)));
}

async function deriveKey(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encrypt(key, plaintext, aad, iv) {
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: encoder.encode(aad),
      tagLength: 128,
    },
    key,
    encoder.encode(plaintext),
  );
  return base64(concat(iv, new Uint8Array(ciphertext)));
}

function recordJson(record) {
  return JSON.stringify({
    site: record.site,
    email: record.email,
    username: record.username,
    password: record.password,
    comment: record.comment,
  });
}

const iterations = 600_000;
const passphrase = 'correct horse battery staple';
const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const key = await deriveKey(passphrase, salt, iterations);

const vaultCheckIv = Buffer.from('0f0e0d0c0b0a090807060504', 'hex');
const vaultCheck = await encrypt(
  key,
  'sheetkeep-vault-check-v1',
  'vault-check',
  vaultCheckIv,
);

const records = [
  {
    id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
    version: 1,
    schemaVersion: 1,
    iv: Buffer.from('101112131415161718191a1b', 'hex'),
    record: {
      site: 'example.com',
      email: 'ada@example.com',
      username: '',
      password: 'correct horse battery staple',
      comment: 'Personal account',
    },
  },
  {
    id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    version: 7,
    schemaVersion: 1,
    iv: Buffer.from('202122232425262728292a2b', 'hex'),
    record: {
      site: '192.168.1.1',
      email: '',
      username: 'admin',
      password: 'Tr0ub4dor&3',
      comment: '',
    },
  },
];

const recordVectors = [];
for (const entry of records) {
  const aad = `${entry.schemaVersion}|${entry.id}|${entry.version}`;
  const plaintext = recordJson(entry.record);
  const cell = await encrypt(key, plaintext, aad, entry.iv);
  recordVectors.push({
    id: entry.id,
    version: entry.version,
    schemaVersion: entry.schemaVersion,
    aad,
    iv: base64(entry.iv),
    plaintext: entry.record,
    plaintextJson: plaintext,
    cell,
  });
}

const vectors = {
  formatVersion: 1,
  note: 'Canonical Sheetkeep crypto vectors. Do not regenerate unless the format changes.',
  kdf: {
    algo: 'PBKDF2-SHA256',
    iterations,
    salt: base64(salt),
    passphrase,
  },
  vaultCheck: {
    aad: 'vault-check',
    plaintext: 'sheetkeep-vault-check-v1',
    iv: base64(vaultCheckIv),
    cell: vaultCheck,
  },
  records: recordVectors,
  tamper: {
    recordId: records[0].id,
    cell: recordVectors[0].cell,
  },
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'packages/core/test/vectors/vault-vectors.json');
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(vectors, null, 2)}\n`, 'utf8');
console.log(`Wrote ${out}`);

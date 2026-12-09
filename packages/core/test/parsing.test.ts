import { describe, expect, it } from 'vitest';
import {
  indexRows,
  keyMetaToJson,
  metaToMap,
  parseKeyMeta,
  parseMetaRows,
  parseVaultRows,
  rawRowToValues,
} from '../src/vault/parsing.js';

describe('parseVaultRows', () => {
  it('keeps row numbers and tolerates short/trailing rows', () => {
    const parsed = parseVaultRows([
      ['id-1', '1', '2024-01-01', 'cell-1', 'abcdabcd'],
      ['id-2'],
      [],
      ['id-3', 'not-a-number', '', 'cell-3'],
    ]);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]!.rowIndex).toBe(2);
    expect(parsed[1]!.rowIndex).toBe(3);
    expect(parsed[2]!.rowIndex).toBe(5);
    expect(parsed[1]!.row.version).toBe(1);
    expect(parsed[1]!.row.updated_at).toBe('');
    expect(parsed[1]!.row.key_id).toBe('');
    expect(parsed[2]!.row.version).toBe(1);
  });

  it('converts a raw row back to sheet values', () => {
    expect(
      rawRowToValues({
        id: 'abc',
        version: 3,
        updated_at: 'now',
        data: 'cell',
        key_id: 'deadbeef',
      }),
    ).toEqual(['abc', '3', 'now', 'cell', 'deadbeef']);
  });

  it('builds an id to row index map', () => {
    const parsed = parseVaultRows([
      ['a', '1', '', '', 'deadbeef'],
      ['b', '1', '', '', 'deadbeef'],
    ]);
    expect(Array.from(indexRows(parsed).entries())).toEqual([
      ['a', 2],
      ['b', 3],
    ]);
  });
});

describe('parseMetaRows', () => {
  it('parses key/value rows and skips blanks', () => {
    const rows = parseMetaRows([
      ['schema_version', '1'],
      [''],
      ['active_key', 'deadbeef'],
    ]);
    expect(rows).toHaveLength(2);
    expect(metaToMap(rows).get('active_key')).toBe('deadbeef');
    expect(rows[1]!.rowIndex).toBe(4);
  });

  it('round-trips key metadata through the shared JSON shape', () => {
    const json = keyMetaToJson({
      algo: 'PBKDF2-SHA256',
      iterations: 600_000,
      salt: 'c2FsdA==',
      vault_check: 'Y2hlY2s=',
    });
    expect(json).not.toContain('algo');
    expect(JSON.parse(json).kdf).toBe('PBKDF2-SHA256');
    expect(parseKeyMeta(json)).toEqual({
      algo: 'PBKDF2-SHA256',
      iterations: 600_000,
      salt: 'c2FsdA==',
      vault_check: 'Y2hlY2s=',
    });
  });

  it('returns null for malformed key metadata', () => {
    expect(parseKeyMeta(undefined)).toBeNull();
    expect(parseKeyMeta('nope')).toBeNull();
    expect(parseKeyMeta('{"kdf":"PBKDF2-SHA256"}')).toBeNull();
    expect(
      parseKeyMeta('{"kdf":"scrypt","iterations":1,"salt":"x","vault_check":"y"}'),
    ).toBeNull();
  });
});

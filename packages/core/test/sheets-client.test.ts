import { describe, expect, it, vi } from 'vitest';
import { SheetsApiError } from '../src/errors.js';
import type { TokenProvider } from '../src/platform/index.js';
import {
  SheetsClient,
  parseRetryAfter,
  parseRowIndex,
} from '../src/sheets/sheets-client.js';

class FakeTokens implements TokenProvider {
  token = 'token-1';
  invalidations = 0;
  calls: boolean[] = [];

  async getToken(opts: { interactive: boolean }): Promise<string> {
    this.calls.push(opts.interactive);
    return this.token;
  }

  async invalidate(): Promise<void> {
    this.invalidations += 1;
  }

  async grantedScopes(): Promise<string[]> {
    return ['https://www.googleapis.com/auth/drive.file'];
  }
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

function makeResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function makeClient(
  handler: (call: FetchCall, index: number) => Promise<Response> | Response,
  tokens = new FakeTokens(),
) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  const sleep = vi.fn(async () => {});
  const client = new SheetsClient({
    tokens,
    fetchImpl,
    now: () => 1_700_000_000_000,
    sleep,
    minSpacingMs: 0,
  });
  return { client, calls, tokens, sleep };
}

function bodyOf(call: FetchCall): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

describe('SheetsClient URLs and RAW writes', () => {
  it('reads values with UNFORMATTED_VALUE and normalizes cells', async () => {
    const { client, calls } = makeClient(() =>
      makeResponse({ values: [[1, 'abc', true, null]] }),
    );
    const rows = await client.readRows('sheet-id', 'vault!A2:E');
    expect(rows).toEqual([['1', 'abc', 'true', '']]);
    const url = decodeURIComponent(calls[0]!.url);
    expect(url).toContain('/spreadsheets/sheet-id/values/vault!A2:E');
    expect(url).toContain('valueRenderOption=UNFORMATTED_VALUE');
    expect(new Headers(calls[0]!.init.headers).get('Authorization')).toBe('Bearer token-1');
  });

  it('uses valueInputOption=RAW and INSERT_ROWS for append', async () => {
    const { client, calls } = makeClient(() =>
      makeResponse({ updates: { updatedRange: 'vault!A9:E9' } }),
    );
    const result = await client.appendRow('sheet-id', 'vault!A:E', ['a', '1', 'date', 'cell', 'deadbeef']);
    expect(result.rowIndex).toBe(9);
    const url = decodeURIComponent(calls[0]!.url);
    expect(url).toContain('valueInputOption=RAW');
    expect(url).toContain('insertDataOption=INSERT_ROWS');
    expect(bodyOf(calls[0]!)).toEqual({
      values: [['a', '1', 'date', 'cell', 'deadbeef']],
    });
  });

  it('uses PUT with RAW for an update', async () => {
    const { client, calls } = makeClient(() => makeResponse({}));
    await client.updateRow('sheet-id', 'vault!A3:E3', ['a', '2', 'd', 'c', 'deadbeef']);
    expect(calls[0]!.init.method).toBe('PUT');
    expect(decodeURIComponent(calls[0]!.url)).toContain('valueInputOption=RAW');
  });

  it('creates a spreadsheet with two tabs, then writes headers and meta', async () => {
    const { client, calls } = makeClient((_call, index) =>
      index === 0
        ? makeResponse({
            spreadsheetId: 'new-id',
            sheets: [
              { properties: { sheetId: 101, title: 'vault' } },
              { properties: { sheetId: 102, title: 'meta' } },
            ],
          })
        : makeResponse({}),
    );
    const created = await client.createVaultSpreadsheet('My Vault');
    expect(created).toEqual({ spreadsheetId: 'new-id', vaultSheetId: 101 });
    expect(calls).toHaveLength(2);
    const createBody = bodyOf(calls[0]!);
    expect((createBody.properties as { title: string }).title).toBe('My Vault');
    const batchBody = bodyOf(calls[1]!);
    expect(batchBody.valueInputOption).toBe('RAW');
    const data = batchBody.data as { range: string; values: string[][] }[];
    expect(data[0]!.values[0]).toEqual(['id', 'version', 'updated_at', 'data', 'key_id']);
    expect(data[1]!.values[0]).toEqual(['key', 'value']);
    expect(data[1]!.values[1]).toEqual(['schema_version', '1']);
  });

  it('sends the deleteDimension request with zero-based indices', async () => {
    const { client, calls } = makeClient(() => makeResponse({}));
    await client.deleteRow('sheet-id', 101, 5);
    expect(decodeURIComponent(calls[0]!.url)).toContain('/spreadsheets/sheet-id:batchUpdate');
    expect(bodyOf(calls[0]!)).toEqual({
      requests: [
        {
          deleteDimension: {
            range: { sheetId: 101, dimension: 'ROWS', startIndex: 4, endIndex: 5 },
          },
        },
      ],
    });
  });
});

describe('SheetsClient retry and auth policy', () => {
  it('retries a 429 respecting Retry-After', async () => {
    const { client, calls, sleep } = makeClient((_call, index) =>
      index === 0
        ? makeResponse({ error: { message: 'rate limited' } }, 429, { 'retry-after': '0' })
        : makeResponse({ values: [] }),
    );
    await expect(client.readRows('sheet-id', 'vault!A2:E')).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(0);
  });

  it('retries a 503 with backoff and then succeeds', async () => {
    const { client, calls } = makeClient((_call, index) =>
      index === 0
        ? makeResponse({ error: { message: 'unavailable' } }, 503)
        : makeResponse({ values: [['ok']] }),
    );
    await expect(client.readRows('sheet-id', 'vault!A2:E')).resolves.toEqual([['ok']]);
    expect(calls).toHaveLength(2);
  });

  it('gives up after five attempts', async () => {
    const { client, calls } = makeClient(() =>
      makeResponse({ error: { message: 'unavailable' } }, 503),
    );
    await expect(client.readRows('sheet-id', 'vault!A2:E')).rejects.toMatchObject({
      code: 'SERVER',
    });
    expect(calls).toHaveLength(5);
  });

  it('invalidates the token once on 401 and retries', async () => {
    const tokens = new FakeTokens();
    const { client, calls } = makeClient(
      (_call, index) =>
        index === 0 ? makeResponse({}, 401) : makeResponse({ values: [] }),
      tokens,
    );
    await expect(client.readRows('sheet-id', 'vault!A2:E')).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
    expect(tokens.invalidations).toBe(1);
  });

  it('surfaces AUTH after a second 401', async () => {
    const tokens = new FakeTokens();
    const { client, calls } = makeClient(() => makeResponse({}, 401), tokens);
    await expect(client.readRows('sheet-id', 'vault!A2:E')).rejects.toMatchObject({
      code: 'AUTH',
    });
    expect(calls).toHaveLength(2);
    expect(tokens.invalidations).toBe(1);
  });

  it('does not retry a permission error', async () => {
    const { client, calls } = makeClient(() =>
      makeResponse({ error: { message: 'forbidden' } }, 403),
    );
    await expect(client.readRows('sheet-id', 'vault!A2:E')).rejects.toMatchObject({
      code: 'PERMISSION',
    });
    expect(calls).toHaveLength(1);
  });

  it('does not retry a 404', async () => {
    const { client, calls } = makeClient(() => makeResponse({}, 404));
    await expect(client.readRows('sheet-id', 'vault!A2:E')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(calls).toHaveLength(1);
  });

  it('wraps token failures as AUTH', async () => {
    const tokens = new FakeTokens();
    tokens.getToken = async () => {
      throw new Error('no token');
    };
    const { client, calls } = makeClient(() => makeResponse({}), tokens);
    await expect(client.readRows('sheet-id', 'vault!A2:E')).rejects.toBeInstanceOf(
      SheetsApiError,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('SheetsClient queue', () => {
  it('serializes requests', async () => {
    const gateControl: { release: () => void } = { release: () => undefined };
    const gate = new Promise<void>((resolve) => {
      gateControl.release = resolve;
    });
    let active = 0;
    let maximum = 0;
    const { client, calls } = makeClient(async (_call, index) => {
      active += 1;
      maximum = Math.max(maximum, active);
      if (index === 0) await gate;
      active -= 1;
      return makeResponse({ values: [] });
    });

    const first = client.readRows('sheet-id', 'vault!A2:E');
    const second = client.readRows('sheet-id', 'meta!A2:B');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(1);
    gateControl.release();
    await Promise.all([first, second]);
    expect(calls).toHaveLength(2);
    expect(maximum).toBe(1);
  });
});

describe('helpers', () => {
  it('parses updated ranges', () => {
    expect(parseRowIndex('vault!A42:E42')).toBe(42);
    expect(parseRowIndex("'vault'!A7:E7")).toBe(7);
    expect(parseRowIndex('nonsense')).toBeUndefined();
  });

  it('parses Retry-After seconds and dates', () => {
    expect(parseRetryAfter('2', 0)).toBe(2000);
    expect(parseRetryAfter('0', 0)).toBe(0);
    expect(parseRetryAfter(null, 0)).toBeUndefined();
    const now = Date.parse('2024-05-01T00:00:00Z');
    expect(parseRetryAfter('Wed, 01 May 2024 00:00:03 GMT', now)).toBe(3000);
  });
});

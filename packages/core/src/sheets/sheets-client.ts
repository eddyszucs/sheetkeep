import { SheetsApiError } from '../errors.js';
import type { TokenProvider } from '../platform/index.js';
import {
  META_HEADER,
  META_TAB,
  normalizeRows,
  rowFromValues,
  VAULT_HEADER,
  VAULT_TAB,
  type AppendResult,
  type CreatedSpreadsheet,
  type SpreadsheetMeta,
  type ValueRange,
  type VaultSheetsApi,
} from './types.js';

const SHEETS_BASE = 'https://sheets.googleapis.com/v4';
const DEFAULT_MIN_SPACING_MS = 200;
const DEFAULT_MAX_ATTEMPTS = 5;

export interface SheetsClientDeps {
  tokens: TokenProvider;
  fetchImpl: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Defaults to 200 ms, the documented queue spacing. */
  minSpacingMs?: number;
  maxAttempts?: number;
}

interface RequestSpec {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function encodeRange(range: string): string {
  return encodeURIComponent(range);
}

function asString(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

export class SheetsClient implements VaultSheetsApi {
  private readonly tokens: TokenProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minSpacingMs: number;
  private readonly maxAttempts: number;

  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;

  constructor(deps: SheetsClientDeps) {
    this.tokens = deps.tokens;
    this.fetchImpl = deps.fetchImpl;
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? defaultSleep;
    this.minSpacingMs = deps.minSpacingMs ?? DEFAULT_MIN_SPACING_MS;
    this.maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  async createVaultSpreadsheet(title: string): Promise<CreatedSpreadsheet> {
    const created = await this.request<{
      spreadsheetId?: string;
      sheets?: { properties?: { sheetId?: number; title?: string } }[];
    }>({
      method: 'POST',
      path: '/spreadsheets',
      body: {
        properties: { title },
        sheets: [{ properties: { title: VAULT_TAB } }, { properties: { title: META_TAB } }],
      },
    });

    if (!created.spreadsheetId) {
      throw new SheetsApiError('Google did not return a spreadsheet id.', null, 'UNKNOWN');
    }
    const vault = created.sheets?.find((sheet) => sheet.properties?.title === VAULT_TAB);
    const vaultSheetId = vault?.properties?.sheetId;
    if (typeof vaultSheetId !== 'number') {
      throw new SheetsApiError('Google did not return the vault sheet id.', null, 'UNKNOWN');
    }

    await this.batchWrite(created.spreadsheetId, [
      { range: `${VAULT_TAB}!A1:E1`, values: [[...VAULT_HEADER]] },
      {
        range: `${META_TAB}!A1:B3`,
        values: [
          [...META_HEADER],
          ['schema_version', '1'],
          ['created_at', new Date(this.now()).toISOString()],
        ],
      },
    ]);

    return { spreadsheetId: created.spreadsheetId, vaultSheetId };
  }

  async getSpreadsheetMeta(id: string): Promise<SpreadsheetMeta> {
    const result = await this.request<{
      properties?: { title?: string };
      sheets?: { properties?: { sheetId?: number; title?: string } }[];
    }>({
      method: 'GET',
      path: `/spreadsheets/${encodeURIComponent(id)}`,
      query: { fields: 'properties.title,sheets.properties(sheetId,title)' },
    });

    return {
      title: result.properties?.title ?? '',
      sheets: (result.sheets ?? []).flatMap((sheet) => {
        const sheetId = sheet.properties?.sheetId;
        const title = sheet.properties?.title;
        return typeof sheetId === 'number' && typeof title === 'string'
          ? [{ sheetId, title }]
          : [];
      }),
    };
  }

  async readRows(id: string, range: string): Promise<string[][]> {
    const result = await this.request<{ values?: unknown }>({
      method: 'GET',
      path: `/spreadsheets/${encodeURIComponent(id)}/values/${encodeRange(range)}`,
      query: { valueRenderOption: 'UNFORMATTED_VALUE' },
    });
    return normalizeRows(result.values);
  }

  async getRow(id: string, sheet: string, rowIndex: number): Promise<string[]> {
    const rows = await this.readRows(id, `${sheet}!A${rowIndex}:E${rowIndex}`);
    return rows[0] ?? [];
  }

  async appendRow(id: string, range: string, row: string[]): Promise<AppendResult> {
    return this.appendRows(id, range, [row]);
  }

  async appendRows(id: string, range: string, rows: string[][]): Promise<AppendResult> {
    const result = await this.request<{ updates?: { updatedRange?: string } }>({
      method: 'POST',
      path: `/spreadsheets/${encodeURIComponent(id)}/values/${encodeRange(range)}:append`,
      query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
      body: { values: rows },
    });
    const updatedRange = result.updates?.updatedRange;
    return {
      updatedRange,
      rowIndex: updatedRange ? parseRowIndex(updatedRange) : undefined,
    };
  }

  async updateRow(id: string, range: string, row: string[]): Promise<void> {
    await this.request<unknown>({
      method: 'PUT',
      path: `/spreadsheets/${encodeURIComponent(id)}/values/${encodeRange(range)}`,
      query: { valueInputOption: 'RAW' },
      body: { values: [row] },
    });
  }

  async batchWrite(id: string, ranges: ValueRange[]): Promise<void> {
    await this.request<unknown>({
      method: 'POST',
      path: `/spreadsheets/${encodeURIComponent(id)}/values:batchUpdate`,
      body: {
        valueInputOption: 'RAW',
        data: ranges.map((entry) => ({ range: entry.range, values: entry.values })),
      },
    });
  }

  async deleteRow(id: string, sheetId: number, rowIndex: number): Promise<void> {
    await this.deleteRows(id, sheetId, rowIndex - 1, rowIndex);
  }

  /**
   * Deletes zero-based `[startIndex, endIndex)` rows. `deleteRow` translates
   * the 1-based row number the repository uses.
   */
  async deleteRows(
    id: string,
    sheetId: number,
    startIndex: number,
    endIndex: number,
  ): Promise<void> {
    if (endIndex <= startIndex) return;
    await this.request<unknown>({
      method: 'POST',
      path: `/spreadsheets/${encodeURIComponent(id)}:batchUpdate`,
      body: {
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId,
                dimension: 'ROWS',
                startIndex,
                endIndex,
              },
            },
          },
        ],
      },
    });
  }

  /** Turns a range like `vault!A42:E42` into the 1-based row number 42. */
  static parseUpdatedRow(updatedRange: string): number | undefined {
    return parseRowIndex(updatedRange);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async request<T>(spec: RequestSpec): Promise<T> {
    return this.enqueue(async () => {
      let attempt = 0;
      let authRetried = false;

      for (;;) {
        await this.waitForSpacing();
        let token: string;
        try {
          token = await this.tokens.getToken({ interactive: false });
        } catch {
          throw new SheetsApiError(
            'Google sign-in is required. Reconnect Google and try again.',
            null,
            'AUTH',
          );
        }

        let response: Response;
        try {
          response = await this.fetchImpl(this.buildUrl(spec), {
            method: spec.method,
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              ...(spec.body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(spec.body === undefined ? {} : { body: JSON.stringify(spec.body) }),
          });
        } catch {
          if (attempt >= this.maxAttempts - 1) {
            throw new SheetsApiError(
              'Could not reach Google Sheets. Check the connection and try again.',
              null,
              'NETWORK',
            );
          }
          attempt += 1;
          await this.sleep(this.backoff(attempt));
          continue;
        }

        if (response.status === 401) {
          if (authRetried) {
            throw new SheetsApiError(
              'Google sign-in expired. Reconnect Google and try again.',
              401,
              'AUTH',
            );
          }
          authRetried = true;
          try {
            await this.tokens.invalidate();
          } catch {
            throw new SheetsApiError(
              'Google sign-in expired. Reconnect Google and try again.',
              401,
              'AUTH',
            );
          }
          continue;
        }

        if (response.ok) {
          if (response.status === 204) return undefined as T;
          try {
            return (await response.json()) as T;
          } catch {
            throw new SheetsApiError('Google returned an unreadable response.', response.status, 'UNKNOWN');
          }
        }

        const error = await this.toError(response);
        const retryable = error.code === 'RATE_LIMIT' || error.code === 'SERVER';
        if (!retryable || attempt >= this.maxAttempts - 1) {
          throw error;
        }
        attempt += 1;
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'), this.now());
        await this.sleep(retryAfter ?? this.backoff(attempt));
      }
    });
  }

  private async waitForSpacing(): Promise<void> {
    const elapsed = this.now() - this.lastRequestAt;
    if (elapsed < this.minSpacingMs) {
      await this.sleep(this.minSpacingMs - elapsed);
    }
    this.lastRequestAt = this.now();
  }

  private backoff(attempt: number): number {
    const base = Math.min(30_000, 500 * 2 ** Math.max(0, attempt - 1));
    return base + Math.floor(Math.random() * 250);
  }

  private buildUrl(spec: RequestSpec): string {
    const params = new URLSearchParams(spec.query ?? {});
    const query = params.toString();
    return `${SHEETS_BASE}${spec.path}${query ? `?${query}` : ''}`;
  }

  private async toError(response: Response): Promise<SheetsApiError> {
    let detail = '';
    try {
      const text = await response.text();
      if (text) {
        try {
          const parsed = JSON.parse(text) as { error?: { message?: unknown } };
          if (typeof parsed.error?.message === 'string') {
            detail = parsed.error.message.slice(0, 300);
          }
        } catch {
          detail = '';
        }
      }
    } catch {
      detail = '';
    }

    if (response.status === 401) {
      return new SheetsApiError(
        'Google sign-in expired. Reconnect Google and try again.',
        401,
        'AUTH',
      );
    }
    if (response.status === 403) {
      return new SheetsApiError(
        detail ||
          'This Google account cannot access the sheet. Both clients must use the same Cloud project and the sheet id must match.',
        403,
        'PERMISSION',
      );
    }
    if (response.status === 404) {
      return new SheetsApiError(
        detail ||
          'The sheet was not found. It may have been deleted, or this app has no access to it.',
        404,
        'NOT_FOUND',
      );
    }
    if (response.status === 429) {
      return new SheetsApiError(
        detail || 'Google Sheets rate limit reached. Retrying.',
        429,
        'RATE_LIMIT',
      );
    }
    if (response.status >= 500) {
      return new SheetsApiError(
        detail || `Google Sheets is unavailable (HTTP ${response.status}).`,
        response.status,
        'SERVER',
      );
    }
    return new SheetsApiError(
      detail || `Google Sheets rejected the request (HTTP ${response.status}).`,
      response.status,
      'BAD_REQUEST',
    );
  }
}

export function parseRowIndex(range: string): number | undefined {
  // vault!A42:E42 or 'vault'!A42:E42
  const match = /![A-Za-z]+(\d+)/.exec(range);
  if (!match) return undefined;
  const value = Number.parseInt(match[1] ?? '', 10);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(60_000, Math.round(seconds * 1000));
  }
  const date = Date.parse(value);
  if (Number.isFinite(date)) {
    return Math.min(60_000, Math.max(0, date - nowMs));
  }
  return undefined;
}

export { rowFromValues, asString };

import { SheetsApiError } from '../../src/errors.js';
import type {
  AppendResult,
  CreatedSpreadsheet,
  SpreadsheetMeta,
  ValueRange,
} from '../../src/sheets/types.js';
import type { VaultSetupSheetsApi } from '../../src/vault/setup.js';

const ID = 'test-spreadsheet-id';

export class FakeSheets implements VaultSetupSheetsApi {
  spreadsheetId = ID;
  vaultSheetId = 10;
  metaSheetId = 11;
  title = 'Sheetkeep Test';
  offline = false;
  readCount = 0;
  writeCount = 0;

  private data: Record<'vault' | 'meta', string[][]> = {
    vault: [],
    meta: [],
  };

  constructor() {
    this.reset();
  }

  reset(): void {
    this.spreadsheetId = ID;
    this.vaultSheetId = 10;
    this.metaSheetId = 11;
    this.offline = false;
    this.readCount = 0;
    this.writeCount = 0;
    this.data = {
      vault: [['id', 'version', 'updated_at', 'data', 'key_id']],
      meta: [
        ['key', 'value'],
        ['schema_version', '1'],
        ['created_at', '2024-01-01T00:00:00.000Z'],
      ],
    };
  }

  rows(tab: 'vault' | 'meta'): string[][] {
    return this.data[tab];
  }

  async createVaultSpreadsheet(title: string): Promise<CreatedSpreadsheet> {
    this.assertOnline();
    this.reset();
    this.title = title;
    return { spreadsheetId: this.spreadsheetId, vaultSheetId: this.vaultSheetId };
  }

  async getSpreadsheetMeta(_id: string): Promise<SpreadsheetMeta> {
    this.assertOnline();
    return {
      title: this.title,
      sheets: [
        { sheetId: this.vaultSheetId, title: 'vault' },
        { sheetId: this.metaSheetId, title: 'meta' },
      ],
    };
  }

  async readRows(_id: string, range: string): Promise<string[][]> {
    this.assertOnline();
    this.readCount += 1;
    const parsed = parseRange(range);
    const rows = this.data[parsed.tab];
    const end = parsed.endRow ?? rows.length;
    const result: string[][] = [];
    for (let row = parsed.startRow; row <= end; row += 1) {
      const cells = rows[row - 1];
      if (!cells) continue;
      result.push(cells.slice(parsed.startColumn - 1, parsed.endColumn));
    }
    return result;
  }

  async getRow(_id: string, sheet: string, rowIndex: number): Promise<string[]> {
    this.assertOnline();
    this.readCount += 1;
    return [...(this.data[sheet as 'vault' | 'meta'][rowIndex - 1] ?? [])];
  }

  async appendRow(_id: string, range: string, row: string[]): Promise<AppendResult> {
    return this.appendRows(_id, range, [row]);
  }

  async appendRows(_id: string, range: string, rows: string[][]): Promise<AppendResult> {
    this.assertOnline();
    this.writeCount += 1;
    const tab = tabOf(range);
    this.data[tab].push(...rows.map((row) => [...row]));
    const start = this.data[tab].length - rows.length + 1;
    return {
      updatedRange: `${tab}!A${start}:E${start + rows.length - 1}`,
      rowIndex: start,
    };
  }

  async updateRow(_id: string, range: string, row: string[]): Promise<void> {
    this.assertOnline();
    this.writeCount += 1;
    this.writeRange(range, [row]);
  }

  async batchWrite(_id: string, ranges: ValueRange[]): Promise<void> {
    this.assertOnline();
    this.writeCount += 1;
    for (const entry of ranges) {
      this.writeRange(entry.range, entry.values);
    }
  }

  async deleteRow(_id: string, sheetId: number, rowIndex: number): Promise<void> {
    await this.deleteRows(_id, sheetId, rowIndex - 1, rowIndex);
  }

  async deleteRows(
    _id: string,
    sheetId: number,
    startIndex: number,
    endIndex: number,
  ): Promise<void> {
    this.assertOnline();
    this.writeCount += 1;
    this.data[sheetId === this.vaultSheetId ? 'vault' : 'meta'].splice(
      startIndex,
      endIndex - startIndex,
    );
  }

  private writeRange(range: string, values: string[][]): void {
    const parsed = parseRange(range);
    const sheet = this.data[parsed.tab];
    values.forEach((row, rowOffset) => {
      const target = parsed.startRow + rowOffset;
      while (sheet.length < target) sheet.push([]);
      const cells = sheet[target - 1]!;
      row.forEach((value, columnOffset) => {
        const column = parsed.startColumn - 1 + columnOffset;
        while (cells.length < column) cells.push('');
        cells[column] = value;
      });
    });
  }

  private assertOnline(): void {
    if (this.offline) {
      throw new SheetsApiError('offline', null, 'NETWORK');
    }
  }
}

function tabOf(range: string): 'vault' | 'meta' {
  const tab = range.split('!')[0];
  if (tab !== 'vault' && tab !== 'meta') throw new Error(`Unexpected tab in range: ${range}`);
  return tab;
}

interface ParsedRange {
  tab: 'vault' | 'meta';
  startRow: number;
  endRow: number | null;
  startColumn: number;
  endColumn: number;
}

function columnNumber(letter: string): number {
  let value = 0;
  for (const char of letter) {
    value = value * 26 + (char.charCodeAt(0) - 64);
  }
  return value;
}

function parseRange(range: string): ParsedRange {
  const match = /^([^!]+)!A(\d+):([A-Z]+)(\d+)?$/.exec(range);
  if (!match) throw new Error(`Unexpected range: ${range}`);
  const tab = match[1] as 'vault' | 'meta';
  if (tab !== 'vault' && tab !== 'meta') throw new Error(`Unexpected tab: ${tab}`);
  return {
    tab,
    startRow: Number(match[2]),
    endRow: match[4] ? Number(match[4]) : null,
    startColumn: 1,
    endColumn: columnNumber(match[3]!),
  };
}

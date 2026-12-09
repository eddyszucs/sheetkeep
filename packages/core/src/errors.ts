export class VaultError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

export class NotUnlockedError extends VaultError {
  constructor() {
    super('The vault is locked.', 'NOT_UNLOCKED');
    this.name = 'NotUnlockedError';
  }
}

export class LockoutError extends VaultError {
  readonly remainingMs: number;
  readonly lockedUntil: number;

  constructor(remainingMs: number, lockedUntil: number) {
    super('Too many failed attempts. Try again later.', 'LOCKOUT');
    this.name = 'LockoutError';
    this.remainingMs = remainingMs;
    this.lockedUntil = lockedUntil;
  }
}

export class WrongPassphraseError extends VaultError {
  readonly fails: number;
  readonly remainingAttempts: number;
  readonly lockedUntil: number | null;

  constructor(fails: number, remainingAttempts: number, lockedUntil: number | null) {
    super('Wrong passphrase.', 'WRONG_PASSPHRASE');
    this.name = 'WrongPassphraseError';
    this.fails = fails;
    this.remainingAttempts = remainingAttempts;
    this.lockedUntil = lockedUntil;
  }
}

export class SchemaVersionError extends VaultError {
  readonly found: number;
  readonly supported: number;

  constructor(found: number, supported: number) {
    super(
      `This sheet uses schema version ${found}, but this build supports version ${supported}. Update the app before writing.`,
      'SCHEMA_VERSION',
    );
    this.name = 'SchemaVersionError';
    this.found = found;
    this.supported = supported;
  }
}

export class VaultCorruptError extends VaultError {
  constructor(message = 'The vault metadata is incomplete or malformed.') {
    super(message, 'VAULT_CORRUPT');
    this.name = 'VaultCorruptError';
  }
}

export class ConflictError extends VaultError {
  readonly id: string;
  readonly expectedVersion: number;
  readonly remoteVersion: number | null;

  constructor(id: string, expectedVersion: number, remoteVersion: number | null) {
    super(
      remoteVersion === null
        ? 'This entry was removed from the sheet by another device.'
        : 'This entry was changed by another device.',
      'CONFLICT',
    );
    this.name = 'ConflictError';
    this.id = id;
    this.expectedVersion = expectedVersion;
    this.remoteVersion = remoteVersion;
  }
}

export type SheetsErrorCode =
  | 'AUTH'
  | 'PERMISSION'
  | 'NOT_FOUND'
  | 'RATE_LIMIT'
  | 'SERVER'
  | 'NETWORK'
  | 'BAD_REQUEST'
  | 'UNKNOWN';

export class SheetsApiError extends Error {
  readonly status: number | null;
  readonly code: SheetsErrorCode;

  constructor(message: string, status: number | null, code: SheetsErrorCode) {
    super(message);
    this.name = 'SheetsApiError';
    this.status = status;
    this.code = code;
  }
}

export class ImportError extends VaultError {
  constructor(message: string) {
    super(message, 'IMPORT_INVALID');
    this.name = 'ImportError';
  }
}

export function isSheetsApiError(error: unknown): error is SheetsApiError {
  return error instanceof SheetsApiError;
}

export function isAuthError(error: unknown): boolean {
  return error instanceof SheetsApiError && (error.code === 'AUTH' || error.code === 'PERMISSION');
}

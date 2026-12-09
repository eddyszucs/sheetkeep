import type { TokenProvider } from '@sheetkeep/core';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/**
 * chrome.identity owns the token cache and the refresh cycle. The token is
 * held in memory here only for removeCachedAuthToken; it is never persisted.
 */
export class ChromeTokenProvider implements TokenProvider {
  private lastToken: string | null = null;

  async getToken(opts: { interactive: boolean }): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      chrome.identity.getAuthToken(
        {
          interactive: opts.interactive,
          scopes: [DRIVE_FILE_SCOPE],
        },
        (token) => {
          const runtimeError = chrome.runtime.lastError;
          if (runtimeError) {
            reject(new Error(runtimeError.message ?? 'Google sign-in failed.'));
            return;
          }
          if (!token) {
            reject(new Error('Google sign-in did not return an access token.'));
            return;
          }
          this.lastToken = token;
          resolve(token);
        },
      );
    });
  }

  async invalidate(): Promise<void> {
    let token = this.lastToken;
    if (!token) {
      try {
        token = await this.getToken({ interactive: false });
      } catch {
        token = null;
      }
    }
    this.lastToken = null;
    if (!token) return;
    await new Promise<void>((resolve) => {
      chrome.identity.removeCachedAuthToken({ token: token as string }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  }

  /** Drops the in-memory copy on lock without disturbing Chrome's token cache. */
  forget(): void {
    this.lastToken = null;
  }

  async grantedScopes(): Promise<string[]> {
    // chrome.identity exposes no scope introspection API. The manifest asks
    // for exactly this one scope, and getAuthToken() fails if it is not
    // granted, so the requested set is the granted set after a successful call.
    return [DRIVE_FILE_SCOPE];
  }
}

export function getAccountEmail(): Promise<string> {
  return new Promise<string>((resolve) => {
    try {
      chrome.identity.getProfileUserInfo({ accountStatus: 'ANY' }, (info) => {
        if (chrome.runtime.lastError) {
          resolve('');
          return;
        }
        resolve(info.email ?? '');
      });
    } catch {
      resolve('');
    }
  });
}

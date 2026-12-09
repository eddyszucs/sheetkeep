import { reactive } from 'vue';

export const clipboard = reactive({
  active: false,
  remainingSeconds: 0,
  label: '',
  error: '',
});

let tickTimer: number | undefined;
let clearAt = 0;

async function writeClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) throw new Error('The clipboard is not available.');
}

function stopTimer(): void {
  if (tickTimer !== undefined) {
    window.clearInterval(tickTimer);
    tickTimer = undefined;
  }
}

function cancelClear(): void {
  stopTimer();
  clipboard.active = false;
  clipboard.remainingSeconds = 0;
  clipboard.label = '';
}

async function clearNow(): Promise<void> {
  stopTimer();
  clipboard.active = false;
  clipboard.remainingSeconds = 0;
  try {
    await writeClipboard('');
  } catch {
    clipboard.error =
      'Could not clear the clipboard. Copy something else to replace the password.';
  }
}

/** Copies a secret and starts the visible countdown that clears it. */
export async function copySecret(
  value: string,
  clearMs: number,
  label = 'Password',
): Promise<boolean> {
  clipboard.error = '';
  cancelClear();
  try {
    await writeClipboard(value);
  } catch {
    clipboard.error = 'Could not copy to the clipboard.';
    return false;
  }
  clipboard.active = true;
  clipboard.label = label;
  clearAt = Date.now() + clearMs;
  clipboard.remainingSeconds = Math.ceil(clearMs / 1000);
  tickTimer = window.setInterval(() => {
    clipboard.remainingSeconds = Math.max(0, Math.ceil((clearAt - Date.now()) / 1000));
    if (clipboard.remainingSeconds <= 0) {
      void clearNow();
    }
  }, 250);
  return true;
}

/** Copies a non-secret value and cancels any pending secret clear. */
export async function copyPlain(value: string): Promise<boolean> {
  clipboard.error = '';
  cancelClear();
  try {
    await writeClipboard(value);
    return true;
  } catch {
    clipboard.error = 'Could not copy to the clipboard.';
    return false;
  }
}

/** Best-effort clear on popup close. The browser may discard the page first. */
export function clearClipboardBestEffort(): void {
  if (!clipboard.active) return;
  clipboard.active = false;
  stopTimer();
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText('').catch(() => undefined);
  }
}

export function dismissClipboardError(): void {
  clipboard.error = '';
}

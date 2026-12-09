<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import {
  ConflictError,
  DEFAULT_SETTINGS,
  LockoutError,
  STORAGE_KEYS,
  SchemaVersionError,
  SheetsApiError,
  VaultRepository,
  WrongPassphraseError,
  createVault,
  disconnectLocal,
  exportCiphertextReadOnly,
  type SyncState,
  type VaultConfig,
  type VaultEntry,
  type VaultExport,
  type VaultRecord,
  type VaultSettings,
} from '@sheetkeep/core';
import { createSheetsClient, getAccountEmail, store, tokens } from './platform/index.js';
import { clipboard, clearClipboardBestEffort, dismissClipboardError } from './lib/clipboard.js';
import { describeError } from './lib/format.js';
import LockScreen from './components/LockScreen.vue';
import SetupFlow from './components/SetupFlow.vue';
import VaultList from './components/VaultList.vue';
import EntryDetail from './components/EntryDetail.vue';
import EntryForm from './components/EntryForm.vue';
import GeneratorView from './components/GeneratorView.vue';
import SettingsView from './components/SettingsView.vue';

type Screen = 'boot' | 'setup' | 'locked' | 'vault' | 'detail' | 'entry' | 'generator' | 'settings';

interface ConflictState {
  error: ConflictError;
  action: 'update' | 'delete';
  entryId: string;
  record: VaultRecord | null;
}

const sheets = createSheetsClient();
const screen = ref<Screen>('boot');
const config = ref<VaultConfig | null>(null);
const repo = shallowRef<VaultRepository | null>(null);
const entries = ref<VaultEntry[]>([]);
const query = ref('');
const sort = ref<'site' | 'updated'>('site');
const detailEntry = ref<VaultEntry | null>(null);
const editingEntry = ref<VaultEntry | null>(null);
const entryMode = ref<'add' | 'edit'>('add');
const initialPassword = ref('');
const settings = ref<VaultSettings>({ ...DEFAULT_SETTINGS, generator: { ...DEFAULT_SETTINGS.generator } });
const syncState = ref<SyncState>({
  offline: false,
  lastSyncedAt: null,
  unreadable: 0,
  pending: 0,
  error: null,
  errorCode: null,
});
const busy = ref(false);
const error = ref('');
const unlockError = ref('');
const lockoutUntil = ref(0);
const lockReason = ref('');
const notice = ref('');
const conflict = ref<ConflictState | null>(null);
const passphraseResetKey = ref(0);
const setupNotice = ref('');
const readOnlyExportAvailable = ref(false);
const lockErrorCode = ref<string | null>(null);

const accountEmail = computed(() => config.value?.accountEmail ?? '');
const canStartOver = computed(
  () => lockErrorCode.value === 'NOT_FOUND' || lockErrorCode.value === 'PERMISSION',
);
let noticeTimer: number | undefined;
let idleTimer: number | undefined;
let lastActivity = Date.now();

function toast(message: string): void {
  notice.value = message;
  if (noticeTimer !== undefined) window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice.value = '';
  }, 4500);
}

function makeRepo(cfg: VaultConfig): VaultRepository {
  return new VaultRepository({ sheets, store, config: cfg });
}

function applyResult(result: {
  entries: VaultEntry[];
  offline: boolean;
  unreadable: number;
  pending: number;
}): void {
  entries.value = result.entries;
  syncState.value = repo.value
    ? repo.value.syncState()
    : {
        offline: result.offline,
        lastSyncedAt: null,
        unreadable: result.unreadable,
        pending: result.pending,
        error: null,
        errorCode: null,
      };
}

function refreshView(): void {
  if (!repo.value) return;
  entries.value = repo.value.list();
  syncState.value = repo.value.syncState();
  if (detailEntry.value) {
    const current = repo.value.getEntry(detailEntry.value.id);
    detailEntry.value = current ?? null;
    if (!current && screen.value === 'detail') screen.value = 'vault';
  }
}

async function unlock(passphrase: string): Promise<void> {
  if (!repo.value) return;
  busy.value = true;
  unlockError.value = '';
  try {
    const result = await repo.value.unlock(passphrase);
    applyResult(result);
    screen.value = 'vault';
    lockoutUntil.value = 0;
    lockReason.value = '';
    readOnlyExportAvailable.value = false;
    lockErrorCode.value = null;
    if (result.offline) {
      toast('Unlocked from the offline cache. Changes will sync when the connection returns.');
    }
    if (result.pending > 0) {
      toast('Some local changes are still waiting to sync.');
    }
  } catch (caught) {
    if (caught instanceof LockoutError) {
      lockoutUntil.value = caught.lockedUntil;
      lockErrorCode.value = 'LOCKOUT';
      unlockError.value = 'Too many failed attempts. The vault is locked for a short time.';
    } else if (caught instanceof WrongPassphraseError) {
      lockErrorCode.value = 'WRONG_PASSPHRASE';
      unlockError.value =
        caught.remainingAttempts > 0
          ? `Wrong passphrase. ${caught.remainingAttempts} ${
              caught.remainingAttempts === 1 ? 'attempt' : 'attempts'
            } left.`
          : 'Wrong passphrase. The vault is now locked out.';
      if (caught.lockedUntil) lockoutUntil.value = caught.lockedUntil;
    } else if (caught instanceof SchemaVersionError) {
      readOnlyExportAvailable.value = true;
      lockErrorCode.value = 'SCHEMA_VERSION';
      unlockError.value = describeError(caught);
    } else if (caught instanceof SheetsApiError) {
      lockErrorCode.value = caught.code;
      unlockError.value = describeError(caught);
    } else {
      lockErrorCode.value = null;
      unlockError.value = describeError(caught);
    }
  } finally {
    busy.value = false;
  }
}

async function handleCreate(title: string, passphrase: string): Promise<VaultConfig> {
  // If the sheet was created but a transient unlock failed, retry against the
  // existing sheet instead of creating a second one.
  if (config.value && repo.value) {
    const result = await repo.value.unlock(passphrase);
    applyResult(result);
    settings.value = await repo.value.getSettings();
    lockoutUntil.value = 0;
    return config.value;
  }

  const email = await getAccountEmail();
  const created = await createVault(
    { sheets, store },
    { title, passphrase, accountEmail: email },
  );
  config.value = created;
  const createdRepo = makeRepo(created);
  repo.value = createdRepo;
  const result = await createdRepo.unlock(passphrase);
  applyResult(result);
  settings.value = await createdRepo.getSettings();
  lockoutUntil.value = 0;
  return created;
}

function setupDone(): void {
  screen.value = 'vault';
  setupNotice.value = '';
  toast('Vault created. Keep the sheet private and export a backup regularly.');
}

function lockVault(reason = ''): void {
  repo.value?.lock();
  tokens.forget();
  entries.value = [];
  detailEntry.value = null;
  editingEntry.value = null;
  query.value = '';
  error.value = '';
  unlockError.value = '';
  notice.value = '';
  conflict.value = null;
  readOnlyExportAvailable.value = false;
  lockErrorCode.value = null;
  lockReason.value = reason;
  clearClipboardBestEffort();
  screen.value = 'locked';
}

function clearNotice(): void {
  notice.value = '';
}

function openEntry(entry: VaultEntry): void {
  clearNotice();
  detailEntry.value = entry;
  screen.value = 'detail';
}

function openAdd(): void {
  clearNotice();
  editingEntry.value = null;
  entryMode.value = 'add';
  initialPassword.value = '';
  screen.value = 'entry';
}

function openEdit(): void {
  if (!detailEntry.value) return;
  clearNotice();
  editingEntry.value = detailEntry.value;
  entryMode.value = 'edit';
  initialPassword.value = '';
  screen.value = 'entry';
}

function openGenerator(): void {
  clearNotice();
  screen.value = 'generator';
}

function openSettings(): void {
  clearNotice();
  screen.value = 'settings';
}

function goVault(): void {
  clearNotice();
  screen.value = 'vault';
}

function useGenerated(password: string): void {
  editingEntry.value = null;
  entryMode.value = 'add';
  initialPassword.value = password;
  screen.value = 'entry';
}

function cancelForm(): void {
  clearNotice();
  if (entryMode.value === 'edit' && detailEntry.value) {
    screen.value = 'detail';
  } else {
    screen.value = 'vault';
  }
}

async function saveEntry(record: VaultRecord): Promise<void> {
  if (!repo.value) return;
  busy.value = true;
  error.value = '';
  try {
    let saved: VaultEntry;
    if (entryMode.value === 'add') {
      saved = await repo.value.add(record);
    } else if (editingEntry.value) {
      saved = await repo.value.update(editingEntry.value.id, record);
    } else {
      throw new Error('No entry is being edited.');
    }
    refreshView();
    detailEntry.value = repo.value.getEntry(saved.id) ?? saved;
    screen.value = 'detail';
    if (saved.pending) {
      toast('Saved locally. The change will sync on the next action or refresh.');
    } else {
      toast(entryMode.value === 'add' ? 'Entry added.' : 'Entry saved.');
    }
  } catch (caught) {
    if (caught instanceof ConflictError) {
      conflict.value = {
        error: caught,
        action: 'update',
        entryId: editingEntry.value?.id ?? '',
        record,
      };
    } else {
      error.value = describeError(caught);
    }
  } finally {
    busy.value = false;
  }
}

async function deleteEntry(): Promise<void> {
  if (!repo.value) return;
  const id = detailEntry.value?.id ?? editingEntry.value?.id;
  if (!id) return;
  busy.value = true;
  error.value = '';
  try {
    await repo.value.remove(id);
    detailEntry.value = null;
    editingEntry.value = null;
    refreshView();
    screen.value = 'vault';
    toast(
      repo.value.syncState().pending > 0
        ? 'Deleted locally. The change will sync on the next action or refresh.'
        : 'Entry deleted from the sheet.',
    );
  } catch (caught) {
    if (caught instanceof ConflictError) {
      conflict.value = { error: caught, action: 'delete', entryId: id, record: null };
    } else {
      error.value = describeError(caught);
    }
  } finally {
    busy.value = false;
  }
}

async function refreshVault(): Promise<void> {
  if (!repo.value) return;
  busy.value = true;
  error.value = '';
  try {
    const result = await repo.value.refresh();
    applyResult(result);
    refreshView();
    if (result.offline) toast('No connection. Showing the cached vault.');
    else toast('Vault refreshed.');
  } catch (caught) {
    error.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

async function reconnect(): Promise<void> {
  busy.value = true;
  error.value = '';
  unlockError.value = '';
  try {
    await tokens.getToken({ interactive: true });
    if (repo.value?.isUnlocked()) {
      const result = await repo.value.refresh();
      applyResult(result);
      refreshView();
      toast('Google account reconnected.');
    } else {
      lockReason.value = 'Google account connected. Enter the passphrase to unlock.';
      toast('Google account connected. Enter the passphrase to unlock.');
    }
  } catch (caught) {
    const message = describeError(caught);
    if (screen.value === 'locked') unlockError.value = message;
    else error.value = message;
  } finally {
    busy.value = false;
  }
}

async function saveSettings(next: VaultSettings): Promise<void> {
  settings.value = next;
  if (repo.value) await repo.value.saveSettings(next);
  toast('Preferences saved.');
}

async function changePassphrase(payload: { current: string; next: string }): Promise<void> {
  if (!repo.value) return;
  busy.value = true;
  error.value = '';
  try {
    await repo.value.changePassphrase(payload.current, payload.next);
    passphraseResetKey.value += 1;
    refreshView();
    toast('Passphrase changed. Every row was re-encrypted.');
  } catch (caught) {
    if (caught instanceof WrongPassphraseError) {
      error.value = `Wrong current passphrase. ${caught.remainingAttempts} attempts left.`;
    } else {
      error.value = describeError(caught);
    }
  } finally {
    busy.value = false;
  }
}

function downloadBackup(data: VaultExport): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `sheetkeep-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

async function exportBackup(): Promise<void> {
  if (!repo.value) return;
  busy.value = true;
  error.value = '';
  try {
    const data = await repo.value.exportVault();
    downloadBackup(data);
    toast('Encrypted backup downloaded. It is as safe as the sheet.');
  } catch (caught) {
    error.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

async function exportReadOnlyBackup(): Promise<void> {
  if (!config.value) return;
  busy.value = true;
  unlockError.value = '';
  try {
    const data = await exportCiphertextReadOnly({
      sheets,
      store,
      config: config.value,
    });
    downloadBackup(data);
    lockReason.value =
      'Ciphertext backup downloaded. Update the app before importing it into a newer schema.';
  } catch (caught) {
    unlockError.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

async function importBackup(payload: {
  data: Parameters<VaultRepository['importVault']>[0];
  mode: 'merge' | 'replace';
}): Promise<void> {
  if (!repo.value) return;
  busy.value = true;
  error.value = '';
  try {
    const result = await repo.value.importVault(payload.data, payload.mode);
    if (result.locked) {
      entries.value = [];
      detailEntry.value = null;
      screen.value = 'locked';
      lockReason.value = 'Vault replaced from backup. Unlock with the backup passphrase.';
      toast('Backup imported. Unlock with the backup passphrase.');
    } else {
      refreshView();
      toast(
        result.imported > 0
          ? `Merged ${result.imported} ${result.imported === 1 ? 'entry' : 'entries'}.`
          : 'Nothing newer to merge.',
      );
    }
  } catch (caught) {
    error.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

async function disconnect(): Promise<void> {
  if (!repo.value) return;
  busy.value = true;
  try {
    await disconnectLocal(store);
    repo.value.lock();
    tokens.forget();
    repo.value = null;
    config.value = null;
    entries.value = [];
    detailEntry.value = null;
    settings.value = { ...DEFAULT_SETTINGS, generator: { ...DEFAULT_SETTINGS.generator } };
    lockoutUntil.value = 0;
    lockErrorCode.value = null;
    error.value = '';
    notice.value = '';
    screen.value = 'setup';
    setupNotice.value = 'Disconnected. The Google Sheet was left untouched.';
  } catch (caught) {
    error.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

async function overwriteConflict(): Promise<void> {
  if (!repo.value || !conflict.value) return;
  const active = conflict.value;
  busy.value = true;
  error.value = '';
  try {
    if (active.action === 'update' && active.record) {
      const updated = await repo.value.update(active.entryId, active.record, {
        force: true,
        baseVersion: active.error.remoteVersion ?? undefined,
      });
      detailEntry.value = repo.value.getEntry(updated.id) ?? updated;
      screen.value = 'detail';
    } else if (active.action === 'delete') {
      await repo.value.remove(active.entryId, {
        force: true,
        baseVersion: active.error.remoteVersion ?? undefined,
      });
      detailEntry.value = null;
      screen.value = 'vault';
    }
    conflict.value = null;
    refreshView();
    toast('The sheet row was overwritten as confirmed.');
  } catch (caught) {
    error.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

async function useRemoteConflict(): Promise<void> {
  conflict.value = null;
  detailEntry.value = null;
  goVault();
  await refreshVault();
}

function onPageHide(): void {
  repo.value?.lock();
  tokens.forget();
  clearClipboardBestEffort();
}

function onActivity(): void {
  lastActivity = Date.now();
}

function checkIdle(): void {
  if (!repo.value?.isUnlocked()) return;
  if (screen.value === 'setup' || screen.value === 'locked' || screen.value === 'boot') return;
  if (settings.value.idleTimeoutMs > 0 && Date.now() - lastActivity >= settings.value.idleTimeoutMs) {
    lastActivity = Date.now();
    lockVault('Locked after inactivity.');
  }
}

onMounted(async () => {
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pointerdown', onActivity, { passive: true });
  window.addEventListener('keydown', onActivity);
  idleTimer = window.setInterval(checkIdle, 5_000);

  try {
    const stored = await store.get<VaultConfig>(STORAGE_KEYS.config);
    if (!stored) {
      screen.value = 'setup';
      return;
    }
    config.value = stored;
    const created = makeRepo(stored);
    repo.value = created;
    settings.value = await created.getSettings();
    const lockout = await created.getLockout();
    lockoutUntil.value = lockout.lockedUntil;
    screen.value = 'locked';
  } catch (caught) {
    error.value = describeError(caught);
    screen.value = 'setup';
  }
});

onUnmounted(() => {
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener('pointerdown', onActivity);
  window.removeEventListener('keydown', onActivity);
  if (idleTimer !== undefined) window.clearInterval(idleTimer);
  if (noticeTimer !== undefined) window.clearTimeout(noticeTimer);
});
</script>

<template>
  <div class="app-shell">
    <template v-if="screen === 'boot'">
      <main class="screen lock-screen">
        <p class="muted">Loading…</p>
      </main>
    </template>

    <SetupFlow
      v-else-if="screen === 'setup'"
      :create-vault="handleCreate"
      :notice="setupNotice"
      @done="setupDone"
    />

    <LockScreen
      v-else-if="screen === 'locked'"
      :account-email="accountEmail"
      :error="unlockError"
      :lockout-until="lockoutUntil"
      :busy="busy"
      :notice="lockReason || setupNotice"
      :can-export-read-only="readOnlyExportAvailable"
      :can-start-over="canStartOver"
      @unlock="unlock"
      @reconnect="reconnect"
      @export-readonly="exportReadOnlyBackup"
      @start-over="disconnect"
    />

    <template v-else>
      <header class="topbar">
        <button class="brand" type="button" @click="goVault">Sheetkeep</button>
        <nav class="topbar-actions" aria-label="Vault navigation">
          <button class="link-button" type="button" @click="openGenerator">Generator</button>
          <button class="link-button" type="button" @click="openSettings">Settings</button>
          <button class="link-button" type="button" @click="lockVault('Vault locked.')">Lock</button>
        </nav>
      </header>

      <VaultList
        v-if="screen === 'vault'"
        :entries="entries"
        :query="query"
        :sort="sort"
        :sync="syncState"
        :account-email="accountEmail"
        :busy="busy"
        @update:query="query = $event"
        @update:sort="sort = $event"
        @add="openAdd"
        @open="openEntry"
        @refresh="refreshVault"
        @reconnect="reconnect"
      />

      <EntryDetail
        v-else-if="screen === 'detail' && detailEntry"
        :entry="detailEntry"
        :clear-ms="settings.clipboardClearMs"
        :busy="busy"
        @back="goVault"
        @edit="openEdit"
        @delete="deleteEntry"
      />

      <EntryForm
        v-else-if="screen === 'entry'"
        :mode="entryMode"
        :entry="editingEntry"
        :initial-password="initialPassword"
        :generator-defaults="settings.generator"
        :clear-ms="settings.clipboardClearMs"
        :busy="busy"
        @save="saveEntry"
        @cancel="cancelForm"
        @delete="deleteEntry"
      />

      <GeneratorView
        v-else-if="screen === 'generator'"
        :defaults="settings.generator"
        :clear-ms="settings.clipboardClearMs"
        @back="goVault"
        @use="useGenerated"
      />

      <SettingsView
        v-else-if="screen === 'settings' && config"
        :config="config"
        :account-email="accountEmail"
        :settings="settings"
        :sync="syncState"
        :busy="busy"
        :error="error"
        :passphrase-reset-key="passphraseResetKey"
        @back="goVault"
        @save-settings="saveSettings"
        @change-passphrase="changePassphrase"
        @export="exportBackup"
        @import="importBackup"
        @disconnect="disconnect"
        @reconnect="reconnect"
      />

      <div v-else class="screen">
        <p class="muted">This screen is unavailable.</p>
        <button class="btn btn-small" type="button" @click="goVault">Back to vault</button>
      </div>
    </template>

    <div
      v-if="(error || clipboard.active || clipboard.error || notice) && screen !== 'setup' && screen !== 'locked'"
      class="toast-stack"
      aria-live="polite"
    >
      <div v-if="error" class="toast" role="alert">
        <span class="error-text">{{ error }}</span>
        <button class="link-button" type="button" @click="error = ''">Dismiss</button>
      </div>
      <div v-if="clipboard.error" class="toast">
        <span class="error-text">{{ clipboard.error }}</span>
        <button class="link-button" type="button" @click="dismissClipboardError">Dismiss</button>
      </div>
      <div v-else-if="clipboard.active" class="toast">
        <span class="muted">
          {{ clipboard.label || 'Password' }} copied. Clipboard clears in
          {{ clipboard.remainingSeconds }}s.
        </span>
      </div>
      <div v-if="notice" class="toast">
        <span>{{ notice }}</span>
      </div>
    </div>

    <div v-if="conflict" class="dialog-backdrop" role="presentation">
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
        <h2 id="conflict-title">The sheet changed</h2>
        <p class="small">
          {{ conflict.error.message }}
          <template v-if="conflict.error.remoteVersion !== null">
            The sheet has version {{ conflict.error.remoteVersion }}. Choose which version to keep.
          </template>
        </p>
        <div class="stack-tight">
          <button
            v-if="conflict.error.remoteVersion !== null"
            class="btn btn-primary btn-small"
            type="button"
            :disabled="busy"
            @click="overwriteConflict"
          >
            Overwrite the sheet row
          </button>
          <button
            class="btn btn-small"
            type="button"
            :disabled="busy"
            @click="useRemoteConflict"
          >
            {{ conflict.error.remoteVersion === null ? 'Reload the sheet' : 'Use the sheet version' }}
          </button>
        </div>
      </div>
    </div>

  </div>
</template>

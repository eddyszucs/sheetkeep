<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  MIN_PASSPHRASE_LENGTH,
  estimatePassphraseStrength,
  inspectExport,
  summarizeExport,
  validateNewPassphrase,
  type ExportSummary,
  type SyncState,
  type VaultConfig,
  type VaultExport,
  type VaultSettings,
} from '@sheetkeep/core';
import { copyPlain } from '../lib/clipboard.js';
import { describeError } from '../lib/format.js';
import PasswordStrength from './PasswordStrength.vue';

const props = defineProps<{
  config: VaultConfig;
  accountEmail: string;
  settings: VaultSettings;
  sync: SyncState;
  busy: boolean;
  error: string;
  passphraseResetKey: number;
}>();

const emit = defineEmits<{
  back: [];
  'save-settings': [settings: VaultSettings];
  'change-passphrase': [payload: { current: string; next: string }];
  export: [];
  import: [payload: { data: VaultExport; mode: 'merge' | 'replace' }];
  disconnect: [];
  reconnect: [];
}>();

const idleTimeoutMs = ref(props.settings.idleTimeoutMs);
const clipboardClearMs = ref(props.settings.clipboardClearMs);
const currentPassphrase = ref('');
const nextPassphrase = ref('');
const confirmation = ref('');
const passphraseError = ref('');
const copyLabel = ref('Copy sheet id');
const fileError = ref('');
const pendingImport = ref<VaultExport | null>(null);
const importSummary = ref<ExportSummary | null>(null);
const importMode = ref<'merge' | 'replace'>('merge');
const importInput = ref<HTMLInputElement | null>(null);
const confirmDisconnect = ref(false);

const strength = computed(() => estimatePassphraseStrength(nextPassphrase.value));
const appVersion = computed(() => chrome.runtime.getManifest().version);
const needsReconnect = computed(
  () => props.sync.errorCode === 'AUTH' || props.sync.errorCode === 'PERMISSION',
);

watch(
  () => props.settings,
  (value) => {
    idleTimeoutMs.value = value.idleTimeoutMs;
    clipboardClearMs.value = value.clipboardClearMs;
  },
  { deep: true },
);

watch(
  () => props.passphraseResetKey,
  () => {
    currentPassphrase.value = '';
    nextPassphrase.value = '';
    confirmation.value = '';
    passphraseError.value = '';
  },
);

function savePreference(): void {
  emit('save-settings', {
    ...props.settings,
    idleTimeoutMs: idleTimeoutMs.value,
    clipboardClearMs: clipboardClearMs.value,
  });
}

async function copySheetId(): Promise<void> {
  const ok = await copyPlain(props.config.spreadsheetId);
  copyLabel.value = ok ? 'Copied' : 'Copy failed';
  window.setTimeout(() => {
    copyLabel.value = 'Copy sheet id';
  }, 1500);
}

function changePassphrase(): void {
  passphraseError.value = '';
  const lengthError = validateNewPassphrase(nextPassphrase.value);
  if (lengthError) {
    passphraseError.value = lengthError;
    return;
  }
  if (nextPassphrase.value !== confirmation.value) {
    passphraseError.value = 'The new passphrases do not match.';
    return;
  }
  if (!currentPassphrase.value) {
    passphraseError.value = 'Enter the current passphrase.';
    return;
  }
  emit('change-passphrase', {
    current: currentPassphrase.value,
    next: nextPassphrase.value,
  });
}

function openImport(): void {
  fileError.value = '';
  pendingImport.value = null;
  importSummary.value = null;
  importInput.value?.click();
}

async function handleFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  fileError.value = '';
  try {
    const text = await file.text();
    const parsed: unknown = JSON.parse(text);
    const data = inspectExport(parsed);
    pendingImport.value = data;
    importSummary.value = summarizeExport(data);
    importMode.value = 'merge';
  } catch (caught) {
    pendingImport.value = null;
    importSummary.value = null;
    fileError.value = describeError(caught);
  }
}

function confirmImport(): void {
  if (!pendingImport.value) return;
  emit('import', { data: pendingImport.value, mode: importMode.value });
  pendingImport.value = null;
  importSummary.value = null;
}
</script>

<template>
  <main class="screen">
    <div class="screen-header">
      <button class="btn btn-quiet btn-small back-button" type="button" @click="emit('back')">
        Back
      </button>
    </div>

    <h1>Settings</h1>

    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <div v-if="sync.error" class="notice notice-danger">
      <p>{{ sync.error }}</p>
      <button
        v-if="needsReconnect"
        class="btn btn-small mt-2"
        type="button"
        :disabled="busy"
        @click="emit('reconnect')"
      >
        Reconnect Google
      </button>
    </div>

    <section class="settings-section">
      <h2>Google account</h2>
      <p class="small">{{ accountEmail || 'Connected account email unavailable' }}</p>
      <button class="btn btn-small" type="button" :disabled="busy" @click="emit('reconnect')">
        Reconnect Google
      </button>
    </section>

    <section class="settings-section">
      <h2>Sheet</h2>
      <p class="small muted">{{ config.spreadsheetTitle }}</p>
      <code class="sheet-id mono">{{ config.spreadsheetId }}</code>
      <div class="row">
        <button class="btn btn-small" type="button" @click="copySheetId">{{ copyLabel }}</button>
        <span class="hint">Use this id to identify the sheet.</span>
      </div>
      <p class="hint">
        Keep the sheet private. Its contents are encrypted, but the sheet should never be shared.
      </p>
    </section>

    <section class="settings-section">
      <h2>Vault behaviour</h2>
      <div class="field">
        <label for="idle-timeout">Lock after inactivity</label>
        <select
          id="idle-timeout"
          v-model.number="idleTimeoutMs"
          class="select"
          @change="savePreference"
        >
          <option :value="60_000">1 minute</option>
          <option :value="5 * 60_000">5 minutes</option>
          <option :value="15 * 60_000">15 minutes</option>
          <option :value="30 * 60_000">30 minutes</option>
        </select>
      </div>
      <div class="field">
        <label for="clipboard-delay">Clear the clipboard after</label>
        <select
          id="clipboard-delay"
          v-model.number="clipboardClearMs"
          class="select"
          @change="savePreference"
        >
          <option :value="10_000">10 seconds</option>
          <option :value="20_000">20 seconds</option>
          <option :value="30_000">30 seconds</option>
        </select>
      </div>
    </section>

    <section class="settings-section">
      <h2>Change passphrase</h2>
      <p class="hint">
        Re-encrypts every row with a new key. Keep an encrypted export before changing it.
      </p>
      <form class="stack" @submit.prevent="changePassphrase">
        <div class="field">
          <label for="current-passphrase">Current passphrase</label>
          <input
            id="current-passphrase"
            v-model="currentPassphrase"
            class="input"
            type="password"
            autocomplete="current-password"
          />
        </div>
        <div class="field">
          <label for="next-passphrase">New passphrase</label>
          <input
            id="next-passphrase"
            v-model="nextPassphrase"
            class="input"
            type="password"
            autocomplete="new-password"
          />
          <PasswordStrength :passphrase="nextPassphrase" />
        </div>
        <div class="field">
          <label for="next-confirmation">Confirm new passphrase</label>
          <input
            id="next-confirmation"
            v-model="confirmation"
            class="input"
            type="password"
            autocomplete="new-password"
          />
        </div>
        <p v-if="passphraseError" class="error-text" role="alert">{{ passphraseError }}</p>
        <button
          class="btn btn-small"
          type="submit"
          :disabled="busy || strength.bits === 0"
        >
          {{ busy ? 'Working…' : 'Change passphrase' }}
        </button>
        <p class="hint">Minimum {{ MIN_PASSPHRASE_LENGTH }} characters. There is no recovery.</p>
      </form>
    </section>

    <section class="settings-section">
      <h2>Encrypted backup</h2>
      <p class="hint">
        The export contains ciphertext rows and the meta tab. It is as safe as the sheet, and it is
        the only recovery path if the sheet is lost.
      </p>
      <div class="row">
        <button class="btn btn-small" type="button" :disabled="busy" @click="emit('export')">
          Export backup
        </button>
        <button class="btn btn-small" type="button" :disabled="busy" @click="openImport">
          Import backup
        </button>
        <input
          ref="importInput"
          class="sr-only"
          type="file"
          accept="application/json,.json"
          @change="handleFile"
        />
      </div>
      <p v-if="fileError" class="error-text" role="alert">{{ fileError }}</p>

      <div v-if="importSummary && pendingImport" class="card-flat stack-tight">
        <h3>Backup preview</h3>
        <p class="small">
          {{ importSummary.entryCount }}
          {{ importSummary.entryCount === 1 ? 'entry' : 'entries' }} · schema
          {{ importSummary.schemaVersion }} · key ids
          {{ importSummary.keyIds.join(', ') || 'none' }}
        </p>
        <p class="hint">Exported {{ importSummary.exportedAt }}. Nothing was decrypted.</p>
        <label class="checkbox">
          <input v-model="importMode" type="radio" value="merge" name="import-mode" />
          <span>Merge by id. Rows with the same id keep the newer version.</span>
        </label>
        <label class="checkbox">
          <input v-model="importMode" type="radio" value="replace" name="import-mode" />
          <span>Replace. Deletes the sheet rows and keys, then writes the backup.</span>
        </label>
        <p v-if="importMode === 'replace'" class="notice notice-warning">
          Replace requires unlocking with the backup's passphrase afterwards.
        </p>
        <div class="row">
          <button class="btn btn-primary btn-small" type="button" @click="confirmImport">
            Confirm import
          </button>
          <button class="btn btn-small" type="button" @click="pendingImport = null">
            Cancel
          </button>
        </div>
      </div>
    </section>

    <section class="settings-section">
      <h2>Disconnect</h2>
      <p class="hint">
        Removes the local configuration and the cached ciphertext. The Google Sheet is left
        untouched. You can reconnect by creating a new vault.
      </p>
      <button
        v-if="!confirmDisconnect"
        class="btn btn-danger btn-small"
        type="button"
        @click="confirmDisconnect = true"
      >
        Disconnect this sheet
      </button>
      <div v-else class="card stack-tight">
        <p class="small">
          Disconnect now? The local vault and its cache will be removed. The sheet itself stays in
          Google Drive.
        </p>
        <div class="row">
          <button class="btn btn-danger btn-small" type="button" @click="emit('disconnect')">
            Confirm disconnect
          </button>
          <button class="btn btn-small" type="button" @click="confirmDisconnect = false">
            Cancel
          </button>
        </div>
      </div>
    </section>

    <section class="settings-section">
      <h2>About</h2>
      <p class="small">Sheetkeep {{ appVersion }}</p>
      <p class="footer-note">
        One passphrase encrypts the vault. Nothing secret is stored on disk: no wrapped key, no
        token, no plaintext. The extension asks for identity, profile email and storage
        permissions plus access to the Sheets endpoint.
      </p>
    </section>
  </main>
</template>

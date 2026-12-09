<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  estimatePassphraseStrength,
  validateNewPassphrase,
  type VaultConfig,
} from '@sheetkeep/core';
import { getAccountEmail, tokens } from '../platform/index.js';
import { copyPlain } from '../lib/clipboard.js';
import { describeError } from '../lib/format.js';
import PasswordStrength from './PasswordStrength.vue';

const props = defineProps<{
  createVault: (title: string, passphrase: string) => Promise<VaultConfig>;
  notice: string;
}>();

const emit = defineEmits<{
  done: [];
}>();

const step = ref<1 | 2 | 3 | 4>(1);
const accountEmail = ref('');
const sheetTitle = ref('Sheetkeep Vault');
const passphrase = ref('');
const confirmation = ref('');
const acknowledged = ref(false);
const busy = ref(false);
const error = ref('');
const config = ref<VaultConfig | null>(null);
const copyLabel = ref('Copy sheet id');

const strength = computed(() => estimatePassphraseStrength(passphrase.value));
const passphraseError = computed(() => {
  if (!passphrase.value) return '';
  if (strength.value.acceptable) return '';
  return validateNewPassphrase(passphrase.value) ?? '';
});
const canCreate = computed(
  () =>
    !!sheetTitle.value.trim() &&
    !validateNewPassphrase(passphrase.value) &&
    passphrase.value === confirmation.value &&
    acknowledged.value &&
    !busy.value,
);

async function connect(): Promise<void> {
  busy.value = true;
  error.value = '';
  try {
    await tokens.getToken({ interactive: true });
    accountEmail.value = await getAccountEmail();
    step.value = 2;
  } catch (caught) {
    error.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

function next(): void {
  error.value = '';
  if (step.value === 2) {
    if (!sheetTitle.value.trim()) {
      error.value = 'Give the spreadsheet a name.';
      return;
    }
    step.value = 3;
  }
}

async function create(): Promise<void> {
  if (!canCreate.value) return;
  busy.value = true;
  error.value = '';
  try {
    const created = await props.createVault(sheetTitle.value.trim(), passphrase.value);
    config.value = created;
    passphrase.value = '';
    confirmation.value = '';
    step.value = 4;
  } catch (caught) {
    error.value = describeError(caught);
  } finally {
    busy.value = false;
  }
}

async function copySheetId(): Promise<void> {
  if (!config.value) return;
  const ok = await copyPlain(config.value.spreadsheetId);
  copyLabel.value = ok ? 'Copied' : 'Copy failed';
  window.setTimeout(() => {
    copyLabel.value = 'Copy sheet id';
  }, 1500);
}

onMounted(async () => {
  try {
    await tokens.getToken({ interactive: false });
    accountEmail.value = await getAccountEmail();
    step.value = 2;
  } catch {
    // No cached grant yet; the Connect button handles the interactive flow.
  }
});
</script>

<template>
  <main class="screen">
    <div class="stack-tight">
      <h1>Set up Sheetkeep</h1>
      <p class="muted small">
        The vault lives in a private Google Sheet that this extension creates. Google only ever
        receives ciphertext.
      </p>
    </div>

    <p v-if="notice" class="notice">{{ notice }}</p>

    <div class="stepper" aria-label="Setup progress">
      <span class="stepper-number" :class="{ current: step === 1 }">1</span>
      <span>Account</span>
      <span class="muted">/</span>
      <span class="stepper-number" :class="{ current: step === 2 }">2</span>
      <span>Sheet</span>
      <span class="muted">/</span>
      <span class="stepper-number" :class="{ current: step === 3 }">3</span>
      <span>Passphrase</span>
      <span class="muted">/</span>
      <span class="stepper-number" :class="{ current: step === 4 }">4</span>
      <span>Summary</span>
    </div>

    <p v-if="error" class="error-text" role="alert">{{ error }}</p>

    <section v-if="step === 1" class="stack">
      <h2>Connect Google</h2>
      <p class="muted small">
        Sheetkeep asks for the non-sensitive <span class="mono">drive.file</span> scope. It can
        only see sheets it creates, not the rest of your Drive.
      </p>
      <button class="btn btn-primary" type="button" :disabled="busy" @click="connect">
        {{ busy ? 'Connecting…' : 'Connect Google account' }}
      </button>
    </section>

    <section v-else-if="step === 2" class="stack">
      <div class="notice">
        Connected<template v-if="accountEmail"> as {{ accountEmail }}</template>.
      </div>
      <form class="stack" @submit.prevent="next">
        <div class="field">
          <label for="sheet-title">Spreadsheet name</label>
          <input
            id="sheet-title"
            v-model="sheetTitle"
            class="input"
            type="text"
            maxlength="120"
            autofocus
          />
        </div>
        <button class="btn btn-primary" type="submit">Continue</button>
      </form>
    </section>

    <section v-else-if="step === 3" class="stack">
      <h2>Choose a passphrase</h2>
      <p class="muted small">
        This single passphrase encrypts every entry and unlocks the vault. It is never stored.
      </p>
      <form class="stack" @submit.prevent="create">
        <div class="field">
          <label for="new-passphrase">Passphrase</label>
          <input
            id="new-passphrase"
            v-model="passphrase"
            class="input"
            type="password"
            autocomplete="new-password"
            autofocus
          />
          <PasswordStrength :passphrase="passphrase" />
          <span v-if="passphraseError" class="error-text">{{ passphraseError }}</span>
        </div>
        <div class="field">
          <label for="confirm-passphrase">Confirm passphrase</label>
          <input
            id="confirm-passphrase"
            v-model="confirmation"
            class="input"
            type="password"
            autocomplete="new-password"
          />
          <span
            v-if="confirmation && confirmation !== passphrase"
            class="error-text"
          >
            Passphrases do not match.
          </span>
        </div>
        <label class="checkbox">
          <input v-model="acknowledged" type="checkbox" />
          <span>
            I understand there is no recovery, no hint and no reset. If I forget this passphrase,
            the vault cannot be decrypted.
          </span>
        </label>
        <button class="btn btn-primary" type="submit" :disabled="!canCreate">
          {{ busy ? 'Creating vault…' : 'Create vault' }}
        </button>
      </form>
    </section>

    <section v-else class="stack">
      <h2>Vault created</h2>
      <div class="card stack-tight">
        <span class="field-label">Spreadsheet id</span>
        <code class="sheet-id mono">{{ config?.spreadsheetId }}</code>
        <button class="btn btn-small" type="button" @click="copySheetId">
          {{ copyLabel }}
        </button>
        <p class="hint">
          This id identifies your vault in Google Sheets. Keep the sheet private.
        </p>
      </div>

      <div class="notice notice-warning">
        <strong>Keep the sheet private.</strong> Its contents are ciphertext, but the sheet must
        never be shared. Google's version history may keep old ciphertext after a delete.
      </div>
      <div class="notice notice-warning">
        <strong>No recovery.</strong> There is no reset and no second factor. Export an encrypted
        backup from Settings and keep it somewhere safe.
      </div>

      <button class="btn btn-primary" type="button" @click="emit('done')">Open vault</button>
    </section>
  </main>
</template>

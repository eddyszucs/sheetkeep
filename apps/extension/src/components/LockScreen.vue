<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { formatDuration } from '../lib/format.js';

const props = defineProps<{
  accountEmail: string;
  error: string;
  lockoutUntil: number;
  busy: boolean;
  notice: string;
  canExportReadOnly: boolean;
  canStartOver: boolean;
}>();

const emit = defineEmits<{
  unlock: [passphrase: string];
  reconnect: [];
  'export-readonly': [];
  'start-over': [];
}>();

const passphrase = ref('');
const now = ref(Date.now());
const confirmStartOver = ref(false);
let timer: number | undefined;

const locked = computed(() => props.lockoutUntil > now.value);
const lockoutRemaining = computed(() => formatDuration(props.lockoutUntil - now.value));

function submit(): void {
  if (!passphrase.value || props.busy || locked.value) return;
  const value = passphrase.value;
  passphrase.value = '';
  emit('unlock', value);
}

onMounted(() => {
  timer = window.setInterval(() => {
    now.value = Date.now();
  }, 500);
});

onUnmounted(() => {
  if (timer !== undefined) window.clearInterval(timer);
});
</script>

<template>
  <main class="screen lock-screen">
    <div class="stack">
      <div>
        <div class="lock-brand">Sheetkeep</div>
        <p class="lock-subtitle">Unlock with your vault passphrase.</p>
      </div>

      <p v-if="notice" class="notice">{{ notice }}</p>

      <form class="stack" @submit.prevent="submit">
        <div class="field">
          <label for="unlock-passphrase">Passphrase</label>
          <input
            id="unlock-passphrase"
            v-model="passphrase"
            class="input"
            type="password"
            autocomplete="current-password"
            autofocus
            :disabled="locked || busy"
          />
        </div>

        <p v-if="locked" class="notice notice-warning">
          Too many failed attempts. Try again in {{ lockoutRemaining }}.
        </p>
        <p v-else-if="error" class="error-text" role="alert">{{ error }}</p>

        <button class="btn btn-primary btn-block" type="submit" :disabled="locked || busy || !passphrase">
          {{ busy ? 'Unlocking…' : 'Unlock' }}
        </button>
      </form>

      <div class="footer-note">
        <p v-if="accountEmail">Google account: {{ accountEmail }}</p>
        <p class="mt-1">
          The vault key exists only in this popup. Closing the popup locks the vault.
        </p>
        <p class="mt-1">There is no passphrase recovery. Encrypted exports are the only backup.</p>
      </div>

      <button class="btn btn-quiet btn-small" type="button" :disabled="busy" @click="emit('reconnect')">
        Reconnect Google
      </button>
      <div v-if="canExportReadOnly" class="card-flat stack-tight">
        <p class="small">
          This sheet uses a newer format than this build can read. The ciphertext backup is still
          available; update the app to open it.
        </p>
        <button
          class="btn btn-small"
          type="button"
          :disabled="busy"
          @click="emit('export-readonly')"
        >
          Export ciphertext backup
        </button>
      </div>

      <div v-if="canStartOver" class="card-flat stack-tight">
        <p class="small">
          The sheet could not be opened. If it was deleted or access was revoked, you can remove
          the local configuration and create a new sheet. The old sheet is never modified.
        </p>
        <template v-if="!confirmStartOver">
          <button class="btn btn-small" type="button" @click="confirmStartOver = true">
            Start over
          </button>
        </template>
        <template v-else>
          <p class="error-text">This removes the local config and cache. Continue?</p>
          <div class="row">
            <button
              class="btn btn-danger btn-small"
              type="button"
              :disabled="busy"
              @click="emit('start-over')"
            >
              Confirm start over
            </button>
            <button class="btn btn-small" type="button" @click="confirmStartOver = false">
              Cancel
            </button>
          </div>
        </template>
      </div>
    </div>
  </main>
</template>

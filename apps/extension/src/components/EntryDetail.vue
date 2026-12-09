<script setup lang="ts">
import { ref } from 'vue';
import type { VaultEntry } from '@sheetkeep/core';
import { copySecret } from '../lib/clipboard.js';
import { formatDateTime } from '../lib/format.js';

const props = defineProps<{
  entry: VaultEntry;
  clearMs: number;
  busy: boolean;
}>();

const emit = defineEmits<{
  back: [];
  edit: [];
  delete: [];
}>();

const revealed = ref(false);
const confirmDelete = ref(false);

async function copyPassword(): Promise<void> {
  await copySecret(props.entry.record.password, props.clearMs, 'Password');
}
</script>

<template>
  <main class="screen">
    <div class="screen-header">
      <button class="btn btn-quiet btn-small back-button" type="button" @click="emit('back')">
        Back
      </button>
      <button class="btn btn-small" type="button" :disabled="busy" @click="emit('edit')">
        Edit
      </button>
    </div>

    <div>
      <h1 class="wrap-anywhere">{{ entry.record.site }}</h1>
      <p class="muted small">Updated {{ formatDateTime(entry.updatedAt) }}</p>
      <span v-if="entry.pending" class="badge badge-accent mt-2">Waiting to sync</span>
    </div>

    <div class="detail-list">
      <div class="detail-row">
        <div class="detail-label">Site</div>
        <div class="detail-value">{{ entry.record.site || '—' }}</div>
      </div>
      <div class="detail-row">
        <div class="detail-label">Email</div>
        <div class="detail-value">{{ entry.record.email || '—' }}</div>
      </div>
      <div class="detail-row">
        <div class="detail-label">Username</div>
        <div class="detail-value">{{ entry.record.username || '—' }}</div>
      </div>
      <div class="detail-row">
        <div class="detail-label">Password</div>
        <div class="row-between mt-1">
          <div class="detail-value" :class="{ 'masked-value': !revealed }">
            {{ revealed ? entry.record.password : '••••••••••••' }}
          </div>
        </div>
        <div class="row mt-2">
          <button class="btn btn-small" type="button" @click="revealed = !revealed">
            {{ revealed ? 'Hide' : 'Reveal' }}
          </button>
          <button class="btn btn-small" type="button" @click="copyPassword">Copy</button>
        </div>
      </div>
      <div class="detail-row">
        <div class="detail-label">Comment</div>
        <div class="detail-value">{{ entry.record.comment || '—' }}</div>
      </div>
    </div>

    <section v-if="confirmDelete" class="card stack-tight">
      <p class="small">
        Delete this entry? The row is removed from the Google Sheet. This cannot be undone without
        an encrypted backup.
      </p>
      <div class="row">
        <button class="btn btn-danger btn-small" type="button" :disabled="busy" @click="emit('delete')">
          Confirm delete
        </button>
        <button class="btn btn-small" type="button" @click="confirmDelete = false">Cancel</button>
      </div>
    </section>
    <button
      v-else
      class="btn btn-danger btn-small"
      type="button"
      :disabled="busy"
      @click="confirmDelete = true"
    >
      Delete entry
    </button>
  </main>
</template>

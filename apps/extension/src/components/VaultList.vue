<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { SyncState, VaultEntry } from '@sheetkeep/core';
import { formatRelativeTime } from '../lib/format.js';

const props = defineProps<{
  entries: VaultEntry[];
  query: string;
  sort: 'site' | 'updated';
  sync: SyncState;
  accountEmail: string;
  busy: boolean;
}>();

const emit = defineEmits<{
  'update:query': [value: string];
  'update:sort': [value: 'site' | 'updated'];
  add: [];
  open: [entry: VaultEntry];
  refresh: [];
  reconnect: [];
}>();

const now = ref(Date.now());
let ticker: number | undefined;

const visible = computed(() => {
  const needle = props.query.trim().toLocaleLowerCase();
  const entries = props.entries.filter((entry) => {
    if (!needle) return true;
    const record = entry.record;
    return [record.site, record.email, record.username, record.comment].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    );
  });
  entries.sort((a, b) =>
    props.sort === 'updated'
      ? b.updatedAt.localeCompare(a.updatedAt)
      : a.record.site.localeCompare(b.record.site) || a.id.localeCompare(b.id),
  );
  return entries;
});

const needsReconnect = computed(
  () => props.sync.errorCode === 'AUTH' || props.sync.errorCode === 'PERMISSION',
);

const syncLine = computed(() => {
  void now.value;
  const base = props.sync.lastSyncedAt
    ? `Last synced ${formatRelativeTime(props.sync.lastSyncedAt)}`
    : 'Not synced yet';
  return props.sync.offline ? `${base} · offline cache` : base;
});

onMounted(() => {
  ticker = window.setInterval(() => {
    now.value = Date.now();
  }, 30_000);
});

onUnmounted(() => {
  if (ticker !== undefined) window.clearInterval(ticker);
});
</script>

<template>
  <main class="screen">
    <section class="stack" aria-label="Vault">
      <div class="row-between">
        <div>
          <h1>Vault</h1>
          <p class="muted small">
            {{ entries.length }} {{ entries.length === 1 ? 'entry' : 'entries' }}
            <template v-if="accountEmail"> · {{ accountEmail }}</template>
          </p>
        </div>
        <button class="btn btn-primary btn-small" type="button" :disabled="busy" @click="emit('add')">
          Add entry
        </button>
      </div>

      <div class="row-between">
        <p class="muted small">{{ syncLine }}</p>
        <button class="link-button" type="button" :disabled="busy" @click="emit('refresh')">
          {{ busy ? 'Refreshing…' : 'Refresh' }}
        </button>
      </div>

      <div v-if="sync.offline" class="notice">
        Showing the cached vault. Changes stay local until the connection returns.
      </div>
      <div v-if="sync.pending > 0" class="notice notice-warning">
        {{ sync.pending }} local {{ sync.pending === 1 ? 'change is' : 'changes are' }} waiting to
        sync. It will retry on the next action or refresh.
      </div>
      <div v-if="sync.unreadable > 0" class="notice notice-warning">
        {{ sync.unreadable }} {{ sync.unreadable === 1 ? 'row' : 'rows' }} could not be decrypted
        and are hidden. The rest of the vault is available.
      </div>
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
        <p v-if="sync.errorCode === 'NOT_FOUND'" class="hint mt-2">
          If the sheet was deleted, use Settings → Disconnect to start over.
        </p>
      </div>

      <div class="field">
        <label class="sr-only" for="vault-search">Search the vault</label>
        <input
          id="vault-search"
          class="input"
          type="search"
          placeholder="Search site, email, username or comment"
          :value="query"
          @input="emit('update:query', ($event.target as HTMLInputElement).value)"
        />
      </div>

      <div class="row-between">
        <span class="muted small">{{ visible.length }} shown</span>
        <label class="row small muted">
          Sort
          <select
            class="select"
            style="width: auto; min-height: 28px; padding: 2px 6px"
            :value="sort"
            @change="emit('update:sort', ($event.target as HTMLSelectElement).value as 'site' | 'updated')"
          >
            <option value="site">Site</option>
            <option value="updated">Recently updated</option>
          </select>
        </label>
      </div>

      <div v-if="visible.length > 0" class="entry-list">
        <button
          v-for="entry in visible"
          :key="entry.id"
          class="entry-row"
          type="button"
          @click="emit('open', entry)"
        >
          <div class="row-between">
            <span class="entry-site">{{ entry.record.site }}</span>
            <span v-if="entry.pending" class="badge badge-accent">Local</span>
          </div>
          <div v-if="entry.record.email || entry.record.username" class="entry-identity">
            {{ entry.record.email || entry.record.username }}
          </div>
          <div v-else class="entry-identity">No email or username</div>
          <div class="entry-mask" aria-label="Password hidden">••••••••••••</div>
        </button>
      </div>
      <div v-else class="entry-list">
        <p class="empty">
          <template v-if="query">No entries match "{{ query }}".</template>
          <template v-else>No entries yet. Add the first one.</template>
        </p>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  DEFAULT_GENERATOR_OPTIONS,
  generatePassword,
  validateGeneratorOptions,
  validateRecord,
  type GeneratedPassword,
  type GeneratorOptions,
  type VaultEntry,
  type VaultRecord,
} from '@sheetkeep/core';
import { copySecret } from '../lib/clipboard.js';

const props = defineProps<{
  mode: 'add' | 'edit';
  entry: VaultEntry | null;
  initialPassword: string;
  generatorDefaults: GeneratorOptions;
  clearMs: number;
  busy: boolean;
}>();

const emit = defineEmits<{
  save: [record: VaultRecord];
  cancel: [];
  delete: [];
}>();

const form = ref<VaultRecord>({
  site: '',
  email: '',
  username: '',
  password: '',
  comment: '',
});
const revealed = ref(false);
const validationError = ref('');
const confirmDelete = ref(false);
const showGenerator = ref(false);
const generatorOptions = ref<GeneratorOptions>({
  ...DEFAULT_GENERATOR_OPTIONS,
  ...props.generatorDefaults,
});
const generated = ref<GeneratedPassword | null>(null);
const generatorError = ref('');

const title = computed(() => (props.mode === 'add' ? 'Add entry' : 'Edit entry'));

function syncForm(): void {
  if (props.entry) {
    form.value = { ...props.entry.record };
  } else {
    form.value = {
      site: '',
      email: '',
      username: '',
      password: props.initialPassword || '',
      comment: '',
    };
  }
  revealed.value = false;
  validationError.value = '';
  confirmDelete.value = false;
  showGenerator.value = false;
  generated.value = null;
}

watch(
  () => [props.mode, props.entry?.id, props.initialPassword],
  () => syncForm(),
  { immediate: true },
);

function submit(): void {
  const record: VaultRecord = {
    site: form.value.site.trim(),
    email: form.value.email.trim(),
    username: form.value.username.trim(),
    password: form.value.password,
    comment: form.value.comment.trim(),
  };
  const error = validateRecord(record);
  if (error) {
    validationError.value = error;
    return;
  }
  validationError.value = '';
  emit('save', record);
}

function openGenerator(): void {
  showGenerator.value = true;
  generatorError.value = '';
  if (!generated.value) regenerate();
}

function regenerate(): void {
  const error = validateGeneratorOptions(generatorOptions.value);
  if (error) {
    generatorError.value = error;
    return;
  }
  generatorError.value = '';
  generated.value = generatePassword(generatorOptions.value);
}

function useGenerated(): void {
  if (!generated.value) return;
  form.value.password = generated.value.value;
  revealed.value = true;
  showGenerator.value = false;
}

async function copyGenerated(): Promise<void> {
  if (!generated.value) return;
  await copySecret(generated.value.value, props.clearMs, 'Generated password');
}
</script>

<template>
  <main class="screen">
    <div class="screen-header">
      <button class="btn btn-quiet btn-small back-button" type="button" @click="emit('cancel')">
        Cancel
      </button>
      <button
        v-if="mode === 'edit'"
        class="btn btn-danger btn-small"
        type="button"
        :disabled="busy"
        @click="confirmDelete = true"
      >
        Delete
      </button>
    </div>

    <div>
      <h1>{{ title }}</h1>
      <p class="muted small">Every field except the password is trimmed before saving.</p>
    </div>

    <form class="stack" @submit.prevent="submit">
      <div class="field">
        <label for="entry-site">Site</label>
        <input
          id="entry-site"
          v-model="form.site"
          class="input"
          type="text"
          autocomplete="off"
          autofocus
        />
      </div>

      <div class="field">
        <label for="entry-email">Email</label>
        <input id="entry-email" v-model="form.email" class="input" type="email" autocomplete="off" />
      </div>

      <div class="field">
        <label for="entry-username">Username</label>
        <input
          id="entry-username"
          v-model="form.username"
          class="input"
          type="text"
          autocomplete="off"
        />
        <span class="hint">Email or username is required.</span>
      </div>

      <div class="field">
        <label for="entry-password">Password</label>
        <div class="input-with-action">
          <input
            id="entry-password"
            v-model="form.password"
            class="input"
            :type="revealed ? 'text' : 'password'"
            autocomplete="new-password"
          />
          <button class="btn btn-small" type="button" @click="revealed = !revealed">
            {{ revealed ? 'Hide' : 'Reveal' }}
          </button>
        </div>
        <div class="row">
          <button class="btn btn-small" type="button" @click="openGenerator">Generate</button>
          <span class="hint">Generated values use the system cryptographic random source.</span>
        </div>
      </div>

      <div class="field">
        <label for="entry-comment">Comment</label>
        <textarea
          id="entry-comment"
          v-model="form.comment"
          class="textarea"
          autocomplete="off"
        ></textarea>
      </div>

      <section v-if="showGenerator" class="card-flat stack-tight" aria-label="Password generator">
        <div class="row-between">
          <h3>Generate a password</h3>
          <button class="link-button" type="button" @click="showGenerator = false">Close</button>
        </div>
        <div class="field">
          <label for="generator-length">Length: {{ generatorOptions.length }}</label>
          <input
            id="generator-length"
            v-model.number="generatorOptions.length"
            type="range"
            min="8"
            max="64"
            step="1"
            @input="regenerate"
          />
        </div>
        <div class="stack-tight">
          <label class="checkbox">
            <input v-model="generatorOptions.lowercase" type="checkbox" @change="regenerate" />
            <span>Lowercase</span>
          </label>
          <label class="checkbox">
            <input v-model="generatorOptions.uppercase" type="checkbox" @change="regenerate" />
            <span>Uppercase</span>
          </label>
          <label class="checkbox">
            <input v-model="generatorOptions.digits" type="checkbox" @change="regenerate" />
            <span>Digits</span>
          </label>
          <label class="checkbox">
            <input v-model="generatorOptions.symbols" type="checkbox" @change="regenerate" />
            <span>Symbols</span>
          </label>
          <label class="checkbox">
            <input
              v-model="generatorOptions.excludeAmbiguous"
              type="checkbox"
              @change="regenerate"
            />
            <span>Exclude ambiguous characters (0 O o 1 l I |)</span>
          </label>
        </div>
        <p v-if="generatorError" class="error-text">{{ generatorError }}</p>
        <template v-if="generated">
          <code class="sheet-id mono wrap-anywhere">{{ generated.value }}</code>
          <p class="hint">
            {{ generated.entropyBits }} bits ·
            {{
              generated.entropyBits < 40
                ? 'Weak'
                : generated.entropyBits < 60
                  ? 'Fair'
                  : generated.entropyBits < 80
                    ? 'Strong'
                    : 'Very strong'
            }}
          </p>
          <div class="row">
            <button class="btn btn-small" type="button" @click="regenerate">Regenerate</button>
            <button class="btn btn-small" type="button" @click="copyGenerated">Copy</button>
            <button class="btn btn-primary btn-small" type="button" @click="useGenerated">
              Use this password
            </button>
          </div>
        </template>
        <button v-else class="btn btn-small" type="button" @click="regenerate">Generate</button>
      </section>

      <p v-if="validationError" class="error-text" role="alert">{{ validationError }}</p>

      <button class="btn btn-primary" type="submit" :disabled="busy">
        {{ busy ? 'Saving…' : 'Save entry' }}
      </button>
    </form>

    <section v-if="confirmDelete" class="card stack-tight">
      <p class="small">Delete this entry? The row is removed from the Sheet.</p>
      <div class="row">
        <button class="btn btn-danger btn-small" type="button" :disabled="busy" @click="emit('delete')">
          Confirm delete
        </button>
        <button class="btn btn-small" type="button" @click="confirmDelete = false">Cancel</button>
      </div>
    </section>
  </main>
</template>

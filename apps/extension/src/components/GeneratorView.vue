<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  DEFAULT_GENERATOR_OPTIONS,
  generatePassword,
  validateGeneratorOptions,
  type GeneratedPassword,
  type GeneratorOptions,
} from '@sheetkeep/core';
import { copySecret } from '../lib/clipboard.js';

const props = defineProps<{
  defaults: GeneratorOptions;
  clearMs: number;
}>();

const emit = defineEmits<{
  back: [];
  use: [password: string];
}>();

const options = ref<GeneratorOptions>({ ...DEFAULT_GENERATOR_OPTIONS, ...props.defaults });
const generated = ref<GeneratedPassword | null>(null);
const error = ref('');

const strength = computed(() => {
  if (!generated.value) return '';
  const bits = generated.value.entropyBits;
  if (bits < 40) return 'Weak';
  if (bits < 60) return 'Fair';
  if (bits < 80) return 'Strong';
  return 'Very strong';
});

function regenerate(): void {
  const validation = validateGeneratorOptions(options.value);
  if (validation) {
    error.value = validation;
    return;
  }
  error.value = '';
  generated.value = generatePassword(options.value);
}

async function copy(): Promise<void> {
  if (!generated.value) return;
  await copySecret(generated.value.value, props.clearMs, 'Generated password');
}

function use(): void {
  if (generated.value) emit('use', generated.value.value);
}

onMounted(regenerate);
</script>

<template>
  <main class="screen">
    <div class="screen-header">
      <button class="btn btn-quiet btn-small back-button" type="button" @click="emit('back')">
        Back
      </button>
    </div>

    <div>
      <h1>Password generator</h1>
      <p class="muted small">
        Every selected class appears at least once. Randomness comes from the platform crypto
        source.
      </p>
    </div>

    <div class="field">
      <label for="standalone-length">Length: {{ options.length }}</label>
      <input
        id="standalone-length"
        v-model.number="options.length"
        type="range"
        min="8"
        max="64"
        step="1"
        @input="regenerate"
      />
    </div>

    <div class="stack-tight">
      <label class="checkbox">
        <input v-model="options.lowercase" type="checkbox" @change="regenerate" />
        <span>Lowercase</span>
      </label>
      <label class="checkbox">
        <input v-model="options.uppercase" type="checkbox" @change="regenerate" />
        <span>Uppercase</span>
      </label>
      <label class="checkbox">
        <input v-model="options.digits" type="checkbox" @change="regenerate" />
        <span>Digits</span>
      </label>
      <label class="checkbox">
        <input v-model="options.symbols" type="checkbox" @change="regenerate" />
        <span>Symbols</span>
      </label>
      <label class="checkbox">
        <input v-model="options.excludeAmbiguous" type="checkbox" @change="regenerate" />
        <span>Exclude ambiguous characters (0 O o 1 l I |)</span>
      </label>
    </div>

    <p v-if="error" class="error-text" role="alert">{{ error }}</p>

    <template v-if="generated">
      <code class="sheet-id mono wrap-anywhere">{{ generated.value }}</code>
      <p class="hint">{{ generated.entropyBits }} bits · {{ strength }}</p>
      <div class="row">
        <button class="btn btn-small" type="button" @click="regenerate">Regenerate</button>
        <button class="btn btn-small" type="button" @click="copy">Copy</button>
        <button class="btn btn-primary btn-small" type="button" @click="use">
          Use in new entry
        </button>
      </div>
    </template>
  </main>
</template>

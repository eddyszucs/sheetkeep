<script setup lang="ts">
import { computed } from 'vue';
import { estimatePassphraseStrength } from '@sheetkeep/core';

const props = defineProps<{ passphrase: string }>();

const strength = computed(() => estimatePassphraseStrength(props.passphrase));
const filled = computed(() => {
  if (!props.passphrase) return 0;
  return Math.min(4, Math.max(1, strength.value.score + 1));
});
const tone = computed(() => {
  if (strength.value.bits < 40) return 'weak';
  if (strength.value.bits < 60) return 'fair';
  if (strength.value.bits < 80) return 'strong';
  return 'very-strong';
});
</script>

<template>
  <div class="stack-tight">
    <div class="strength" aria-hidden="true">
      <span
        v-for="index in 4"
        :key="index"
        class="strength-segment"
        :class="index <= filled ? `on-${tone}` : ''"
      ></span>
    </div>
    <div class="row-between">
      <span class="strength-label">
        {{ passphrase ? strength.label : 'Enter a passphrase' }}
        <template v-if="passphrase && strength.bits"> · about {{ strength.bits }} bits</template>
      </span>
      <span class="strength-label" :class="{ 'error-text': passphrase.length > 0 && !strength.acceptable }">
        {{ passphrase.length }} / 12 minimum
      </span>
    </div>
  </div>
</template>

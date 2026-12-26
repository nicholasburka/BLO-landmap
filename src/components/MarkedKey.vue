<template>
  <p class="marked-key" data-testid="marked-key">
    <span class="marked-key-line" aria-hidden="true"></span>
    Outlined: marked places{{ inSets }}
  </p>
</template>

<script setup lang="ts">
/** What the ink outline on a map means. The host draws this only when there is
 *  something outlined, and names the sets only when it is not plain whose. */
import { computed } from 'vue'

const props = withDefaults(defineProps<{ sets?: string[] }>(), { sets: () => [] })
const inSets = computed(() => (props.sets.length ? ` in ${props.sets.join(' and ')}` : ''))
</script>

<style scoped>
.marked-key {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 12px;
  color: var(--blo-ink-soft, #2a2a2a);
}

/* The map's own line: ink in a light casing. */
.marked-key-line {
  flex: 0 0 auto;
  width: 16px;
  height: 12px;
  border: 2px solid #111111;
  border-radius: 2px;
  box-shadow: 0 0 0 1.5px #ffffff;
}
</style>

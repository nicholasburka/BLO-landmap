<template>
  <p class="place-undo" role="status" :data-testid="testid">
    {{ verb }} {{ name }} ·
    <button ref="button" type="button" class="blo-act blo-act--write" :data-testid="`${testid}-undo`" @click.stop="emit('undo')">
      Undo
    </button>
  </p>
</template>

<script setup lang="ts">
/**
 * "Unmarked Shelby County, TN · Undo": what every control that removes a place
 * says afterwards, in place of a question beforehand.
 *
 * The caller decides how long it stands (`UNDO_MS`, in `@/lib/selections`).
 * This ships in the PUBLIC bundle, so it imports nothing of the library's.
 */
import { nextTick, ref, watch } from 'vue'

const props = withDefaults(defineProps<{ name: string; verb?: string; testid?: string }>(), {
  verb: 'Unmarked',
  testid: 'place-undo',
})
const emit = defineEmits<{ undo: [] }>()

const button = ref<HTMLButtonElement | null>(null)

// Only when the press took its own button away with the row, which leaves the
// keyboard nowhere. A reader who has moved on is not pulled back.
watch(
  () => props.name,
  async () => {
    await nextTick()
    if (document.activeElement === document.body) button.value?.focus({ preventScroll: true })
  },
  { immediate: true },
)
</script>

<style scoped>
.place-undo {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin: 0;
  font-size: var(--blo-text-meta);
  white-space: normal;
  color: var(--blo-stone, #6b6560);
}
</style>

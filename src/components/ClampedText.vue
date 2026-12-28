<template>
  <div class="clamped" :class="{ 'clamped--open': open }">
    <p ref="box" class="clamped-text" :style="{ '--clamp-lines': lines }"><slot /></p>
    <button
      v-if="cut || open"
      type="button"
      class="clamped-more"
      :aria-expanded="open"
      :data-testid="testid"
      @click="open = !open"
    >{{ open ? 'Less' : 'More' }}</button>
  </div>
</template>

<script setup lang="ts">
/**
 * A paragraph held to a few lines, with an ellipsis and a "More" when there is
 * more. The button appears only when something is really cut, which depends on
 * the width, so it is measured rather than guessed from the length.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

withDefaults(defineProps<{ lines?: number; testid?: string }>(), { lines: 2, testid: 'clamped-more' })

const open = ref(false)
const cut = ref(false)
const box = ref<HTMLElement | null>(null)

function measure(): void {
  // Open, nothing is cut, and the answer from before still stands.
  if (box.value && !open.value) cut.value = box.value.scrollHeight > box.value.clientHeight + 1
}

const sizes = new ResizeObserver(measure)
onMounted(() => {
  if (box.value) sizes.observe(box.value)
  measure()
})
onBeforeUnmount(() => sizes.disconnect())
</script>

<style scoped>
.clamped {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  min-width: 0;
}

.clamped-text {
  min-width: 0;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--clamp-lines);
  line-clamp: var(--clamp-lines);
  overflow: hidden;
  overflow-wrap: anywhere;
}

.clamped--open .clamped-text {
  display: block;
  overflow: visible;
}

.clamped-more {
  flex: 0 0 auto;
  padding: 0;
  font: inherit;
  font-size: var(--blo-text-meta);
  font-weight: 500;
  line-height: 1.6;
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: underline;
  text-underline-offset: 2px;
  background: none;
  border: 0;
  cursor: pointer;
}

@media (max-width: 640px) {
  .clamped {
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
  }

  .clamped-more {
    min-height: 44px;
    font-size: 14px;
  }
}
</style>

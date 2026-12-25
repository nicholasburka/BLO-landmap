<template>
  <span v-if="internalUser" class="place-toggle" :class="{ 'place-toggle--compact': compact }">
    <!-- The keys are stopped as well as the click, because a set's county row
         is itself pressable and prevents Enter and Space. -->
    <button
      type="button"
      class="blo-act place-toggle-btn"
      :class="{ 'blo-act--write': fills, 'place-toggle-btn--in': isIn }"
      :aria-pressed="isIn"
      :aria-label="compact ? `${sentence}: ${name || geoId}` : undefined"
      :title="full ? `A comparison holds at most ${MAX_COMPARE_COUNTIES} counties` : undefined"
      :disabled="full"
      :data-testid="testid"
      @click.stop="toggle"
      @keydown.enter.stop
      @keydown.space.stop
    >{{ text }}</button>
    <span v-if="error" class="place-toggle-error" role="alert" :data-testid="`${testid}-error`">{{ error }}</span>
  </span>
</template>

<script setup lang="ts">
/**
 * "Add to Places in <set>", wherever a county appears (PP-A2).
 *
 * One control for the county rail, the set's drawer and table, the layer
 * page's county table and the county modal. Where the county goes — the
 * current set, or this device's shortlist — is `@/lib/selections`' business;
 * this only draws the answer and presses it.
 *
 * Nothing at all for a reader with no session, as `AddToSetControl` does it:
 * the public map must not grow so much as a wrapper for this.
 *
 * It loads nothing: `App.vue` calls `loadPlaces()` once, and a table draws
 * 250 of these. Each row's state is a `computed`, so a press re-renders the
 * row it changed and not the other 249.
 *
 * This ships in the PUBLIC bundle, so it imports nothing of the library's.
 */
import { computed, ref } from 'vue'
import { useAuth } from '@/composables/useAuth'
import { MAX_COMPARE_COUNTIES } from '@/lib/compare'
import { addPlace, isPlaced, placesCount, placesLabel, placesReady, placesSet, removePlace } from '@/lib/selections'

const props = withDefaults(
  defineProps<{
    geoId: string
    /** The county's name: a table's buttons are told apart by it. */
    name?: string
    /** For a table row: a word, under a column header that says which set. */
    compact?: boolean
    testid?: string
  }>(),
  { name: '', compact: false, testid: 'place-toggle' },
)

const { internalUser } = useAuth()

const isIn = computed(() => isPlaced(props.geoId))

/** Only the shortlist has a cap worth stopping at; a set holds a thousand. */
const full = computed(
  () => placesReady.value && !placesSet.value && !isIn.value && placesCount.value >= MAX_COMPARE_COUNTIES,
)

/** Which list it is, in full — or without naming one while that is unknown. */
const sentence = computed(() => {
  if (!placesReady.value) return isIn.value ? 'Added' : 'Add'
  return full.value ? 'Shortlist full' : placesLabel(isIn.value)
})

const text = computed(() => {
  if (!props.compact || !placesSet.value) return sentence.value
  return isIn.value ? 'In ✓' : 'Add'
})

/** Fill means consequence (P9-13): adding to a set is stored for its readers,
 *  the shortlist is this browser's. Not in a table, where it would be a solid
 *  green column. */
const fills = computed(() => !props.compact && !isIn.value && !!placesSet.value)

/** Kept with the county it was about: the rail outlives the one it shows. */
const failed = ref<{ geoId: string; error: string } | null>(null)
const error = computed(() => (failed.value?.geoId === props.geoId ? failed.value.error : ''))

async function toggle(): Promise<void> {
  const geoId = props.geoId
  failed.value = null
  const result = await (isIn.value ? removePlace(geoId) : addPlace(geoId))
  if (!result.ok) failed.value = { geoId, error: result.error ?? 'That could not be saved.' }
}
</script>

<style scoped>
.place-toggle {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.35rem;
  min-width: 0;
}

.place-toggle-btn {
  max-width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
}

.place-toggle--compact .place-toggle-btn {
  white-space: nowrap;
}

.place-toggle-btn--in {
  color: var(--blo-stone, #6b6560);
}

.place-toggle-btn:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: 2px;
}

.place-toggle-error {
  max-width: 18rem;
  font-size: var(--blo-text-meta);
  white-space: normal;
  color: var(--blo-orange-deep, #e65100);
}
</style>

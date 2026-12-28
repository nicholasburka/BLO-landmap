<template>
  <span v-if="internalUser && (canPress || isIn)" class="place-toggle" :class="{ 'place-toggle--icon': icon }">
    <!-- A reader who may not change the set still sees what is marked in it. -->
    <span v-if="!canPress" class="place-toggle-fixed" :data-testid="`${testid}-fixed`" :title="icon ? 'Marked' : undefined">
      <template v-if="icon"><MarkIcon filled /><span class="place-toggle-sr">Marked</span></template>
      <template v-else>Marked ✓</template>
    </span>
    <button
      v-else
      ref="button"
      type="button"
      class="blo-act place-toggle-btn"
      :class="{ 'place-toggle-btn--in': isIn, 'place-toggle-btn--fresh': fresh }"
      :aria-pressed="isIn"
      :aria-label="sentence"
      :title="tip"
      :disabled="full"
      :data-place-for="geoId"
      :data-testid="testid"
      @click.stop="toggle"
      @mouseleave="fresh = false"
      @blur="fresh = false"
    >
      <span class="place-toggle-rest">
        <MarkIcon v-if="icon" class="place-toggle-mark" :filled="isIn" />
        <span class="place-toggle-word">{{ words.rest }}</span>
      </span>
      <!-- What a press does, shown on the way to pressing it. Both words are
           always laid out, so the button does not change size under the mouse. -->
      <span v-if="isIn" class="place-toggle-out">
        <MarkIcon v-if="icon" class="place-toggle-mark" />
        <span class="place-toggle-word">{{ words.out }}</span>
      </span>
    </button>
    <template v-if="!home">
      <!-- Where it goes, and the way to it once it is there. -->
      <RouterLink v-if="where" class="place-toggle-where" :to="where.to" :data-testid="`${testid}-where`" @click.stop>
        in {{ where.name }}
      </RouterLink>
      <!-- With no set chosen, where it goes is here and nowhere else. -->
      <span v-if="hint" class="place-toggle-hint" :data-testid="`${testid}-hint`">{{ hint }}</span>
      <PlaceUndo
        v-if="removal"
        :name="removal.name"
        :verb="placesSet ? 'Unmarked' : 'Removed'"
        :testid="`${testid}-removed`"
        @undo="undo"
      />
      <span v-if="error" class="place-toggle-error" role="alert" :data-testid="`${testid}-error`">{{ error }}</span>
    </template>
  </span>
</template>

<script setup lang="ts">
/**
 * "Mark this county", wherever a county appears (PP-A2).
 *
 * One control for the county rail, the set's drawer and table, the layer
 * page's county table and the county modal. On a set's own page it writes to
 * the set on screen (`PLACE_HOME`); everywhere else it goes to the current set,
 * which it names, or to this device's shortlist. That is `@/lib/selections`'
 * business; this only draws the answer and presses it.
 *
 * Unmarking is as quick as marking, with an Undo instead of a question. So
 * neither is a solid `blo-act--write`: fill is for what costs something to
 * take back, and in the rail it would read as one more "Add to set" about a
 * LAYER, when this is about the county.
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
import { computed, inject, nextTick, ref } from 'vue'
import { RouterLink } from 'vue-router'
import MarkIcon from '@/components/MarkIcon.vue'
import PlaceUndo from '@/components/PlaceUndo.vue'
import { useAuth } from '@/composables/useAuth'
import { MAX_COMPARE_COUNTIES } from '@/lib/compare'
import {
  PLACE_HOME,
  addPlace,
  isPlaced,
  placesCount,
  placesReady,
  placesSet,
  removalFrom,
  removePlace,
  undoRemovePlace,
} from '@/lib/selections'

const props = withDefaults(
  defineProps<{
    geoId: string
    /** The county's name, for a screen reader and for the Undo. */
    name?: string
    /** For a table row under a "Marked" header: "Mark" alone. */
    compact?: boolean
    /** For a table's own column: the word on a wide window, and on a narrow
     *  one a flag, empty or filled. */
    icon?: boolean
    testid?: string
  }>(),
  { name: '', compact: false, icon: false, testid: 'place-toggle' },
)

const { internalUser } = useAuth()
const home = inject(PLACE_HOME, null)

const isIn = computed(() => (home ? home.has(props.geoId) : isPlaced(props.geoId)))
const canPress = computed(() => !home || home.canEdit)

/** Is this the device's shortlist? Not until that is known. */
const toShortlist = computed(() => !home && placesReady.value && !placesSet.value)

/** Only the shortlist has a cap worth stopping at; a set holds a thousand. */
const full = computed(() => toShortlist.value && !isIn.value && placesCount.value >= MAX_COMPARE_COUNTIES)

const words = computed(() => {
  if (toShortlist.value) {
    if (full.value) return { rest: 'Shortlist full', out: '' }
    return { rest: isIn.value ? 'On shortlist' : 'Add to shortlist', out: 'Take off shortlist' }
  }
  if (isIn.value) return { rest: 'Marked ✓', out: 'Unmark' }
  return { rest: props.compact || props.icon ? 'Mark' : 'Mark this county', out: '' }
})

/** The shortlist is easy to take for the team's, and easy to lose. */
const BROWSER_ONLY = 'Kept in this browser only.'

/** The whole of it, for a screen reader that hears one button at a time. */
const sentence = computed(() => {
  const county = props.name || 'this county'
  if (toShortlist.value) {
    if (full.value) return `Shortlist full: ${county}`
    return isIn.value ? `On shortlist: ${county}. Press to take off` : `Add to shortlist: ${county}`
  }
  const inSet = !home && placesSet.value ? ` in ${placesSet.value.name}` : ''
  return isIn.value ? `Marked${inSet}: ${county}. Press to unmark` : `Mark ${county}${inSet}`
})

const tip = computed(() => {
  if (full.value) return `A comparison holds at most ${MAX_COMPARE_COUNTIES} counties`
  if (toShortlist.value) return `${sentence.value}. ${BROWSER_ONLY}`
  return props.icon || props.compact ? sentence.value : undefined
})

/** Said where there is room for a line; a table's button says it on hover. */
const hint = computed(() => (toShortlist.value && !props.compact && !props.icon ? BROWSER_ONLY : ''))

const where = computed(() => {
  const set = placesSet.value
  if (home || props.compact || !set) return null
  return { name: set.name, to: `/sets/${encodeURIComponent(set.slug)}?tab=places` }
})

const removal = computed(() => (home || isIn.value ? null : removalFrom(placesSet.value?.slug ?? null, props.geoId)))

/** Just marked, with the mouse still on it: say "Marked", not "Unmark", until
 *  the reader has gone away and come back. */
const fresh = ref(false)

/** Kept with the county it was about: the rail outlives the one it shows. */
const failed = ref<{ geoId: string; error: string } | null>(null)
const error = computed(() => (failed.value?.geoId === props.geoId ? failed.value.error : ''))

async function toggle(): Promise<void> {
  const { geoId, name } = props
  failed.value = null
  fresh.value = !isIn.value
  if (home) {
    await (isIn.value ? home.unmark(geoId, name) : home.mark(geoId))
    return
  }
  const result = await (isIn.value ? removePlace(geoId, name) : addPlace(geoId))
  if (!result.ok) failed.value = { geoId, error: result.error ?? 'That could not be saved.' }
}

const button = ref<HTMLButtonElement | null>(null)

async function undo(): Promise<void> {
  const geoId = props.geoId
  failed.value = null
  const result = await undoRemovePlace(geoId)
  if (!result.ok) failed.value = { geoId, error: result.error ?? 'That could not be saved.' }
  // The Undo that was pressed is gone.
  await nextTick()
  if (document.activeElement === document.body) button.value?.focus({ preventScroll: true })
}
</script>

<style scoped>
.place-toggle {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
}

.place-toggle-btn {
  display: inline-grid;
  justify-items: center;
  align-items: center;
  white-space: nowrap;
}

/* Marked is a state, so it is tinted; the outline alone is an offer. */
.place-toggle-btn--in {
  background: var(--blo-green-soft, rgba(55, 179, 74, 0.12));
  border-color: var(--blo-green-deep, #1f7a2e);
}

.place-toggle-rest,
.place-toggle-out {
  grid-area: 1 / 1;
}

.place-toggle-out {
  visibility: hidden;
}

.place-toggle-btn--in:focus-visible:not(.place-toggle-btn--fresh) .place-toggle-rest {
  visibility: hidden;
}

.place-toggle-btn--in:focus-visible:not(.place-toggle-btn--fresh) .place-toggle-out {
  visibility: visible;
}

/* A finger leaves :hover behind it, and would read "Unmark" after marking. */
@media (hover: hover) {
  .place-toggle-btn--in:hover:not(.place-toggle-btn--fresh) .place-toggle-rest {
    visibility: hidden;
  }

  .place-toggle-btn--in:hover:not(.place-toggle-btn--fresh) .place-toggle-out {
    visibility: visible;
  }
}

.place-toggle-btn:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: 2px;
}

.place-toggle-mark {
  display: none;
}

/* A narrow table has no room for the word; the button's name keeps it. */
@media (max-width: 1023px) {
  .place-toggle--icon .place-toggle-word {
    display: none;
  }

  .place-toggle--icon .place-toggle-mark {
    display: block;
  }

  .place-toggle--icon .place-toggle-btn {
    min-width: 28px;
    padding: 4px;
  }
}

.place-toggle-fixed {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone, #6b6560);
}

.place-toggle-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.place-toggle-hint,
.place-toggle-where {
  min-width: 0;
  font-size: var(--blo-text-meta);
  color: var(--blo-stone, #6b6560);
  overflow-wrap: anywhere;
}

.place-toggle-error {
  max-width: 18rem;
  font-size: var(--blo-text-meta);
  white-space: normal;
  color: var(--blo-orange-deep, #e65100);
}

@media (max-width: 640px) {
  .place-toggle--icon .place-toggle-btn {
    min-width: 44px;
  }
}
</style>

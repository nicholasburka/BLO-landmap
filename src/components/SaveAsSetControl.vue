<template>
  <div class="save-as-set">
    <p v-if="made" class="save-as-set-done blo-type-meta" data-testid="save-as-set-done">
      Saved ·
      <RouterLink :to="setWorkspaceHref(made.slug)">Open {{ made.name }}</RouterLink>
    </p>

    <form v-else-if="formOpen" class="save-as-set-form" data-testid="save-as-set-form" @submit.prevent="save">
      <label class="save-as-set-label" for="save-as-set-name-input">Name this working set</label>
      <input
        id="save-as-set-name-input"
        v-model="name"
        type="text"
        maxlength="120"
        class="save-as-set-input"
        data-testid="save-as-set-name"
      />
      <span class="save-as-set-actions">
        <button
          type="submit"
          class="blo-act blo-act--write"
          data-testid="save-as-set-save"
          :disabled="!canSave"
        >{{ saving ? 'Saving…' : 'Save' }}</button>
        <button
          type="button"
          class="blo-act"
          data-testid="save-as-set-cancel"
          :disabled="saving"
          @click="cancel"
        >Cancel</button>
      </span>
      <p v-if="error" role="alert" class="save-as-set-error blo-type-meta" data-testid="save-as-set-error">
        {{ error }}
      </p>
    </form>

    <button
      v-else
      type="button"
      class="blo-act blo-act--write"
      data-testid="save-as-set"
      :disabled="!hasDrawn"
      @click="reveal"
    >Save as working set</button>
  </div>
</template>

<script setup lang="ts">
/**
 * "Save as working set", from inside a map pane (MW-5).
 *
 * The one implementation: `PaneLens` mounts this at the bottom of the pane's
 * overlay, and `ExploreMapPane` — which had its own copy of this form before
 * this ticket — is now a thin host of it too (see that component's own
 * docblock for which of its old testids moved here).
 *
 * **Never navigates.** Saving replaces the form with a link to the set's own
 * workspace; the reader stays on the host page with the pane still open,
 * which is the whole point of a pane over a hard navigation to `/`.
 *
 * What gets saved is everything DRAWN — the scored county layers (with their
 * live weights and directions), the point/line/state overlays, and the
 * contamination site layers that are on — plus the map's own viewport and
 * the record (if any) the view was opened on. `framing.layers` can be empty:
 * MW-4's bare start means a pane can be legitimately showing only points
 * with nothing scored, and the server's framing validator was relaxed
 * (`parseFraming`, MW-5) specifically so that round-trips instead of 400ing.
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import type { MapLayerState, MapQueryState } from '@/composables/useMapState'
import type { MapFocus } from '@/lib/mapDeepLinks'
import { createWorkingSet, setWorkspaceHref, type SetFraming } from '@/lib/workingSets'
import { friendlyError } from '@/lib/errors'
import { LAYER_REGISTRY } from '@/config/layerRegistry'

const props = withDefaults(
  defineProps<{
    /** The same `MapLayerState` the canvas draws from. */
    layers: MapLayerState
    /** The same `MapQueryState`, for the live weights/directions and the
     *  filters, limit and region axis a saved set should remember too. */
    query: MapQueryState
    /** MW-2's record this view was opened on, if any — forwarded into the
     *  saved framing so the set remembers it. */
    focus?: MapFocus | null
  }>(),
  { focus: null },
)

const formOpen = ref(false)
const name = ref('')
const saving = ref(false)
const error = ref('')
const made = ref<{ slug: string; name: string } | null>(null)

/**
 * Every scored layer id — the five category selections plus the internal
 * ones, and `'contamination'` when its choropleth is on.
 *
 * Deliberately NOT `query.scoring.value`: that computed (`allSelectedLayers`)
 * excludes the precomputed BLO index on purpose, because the index is not
 * part of a WEIGHTED FORMULA — it is drawn straight from its own column. But
 * it is still drawn, and "everything drawn" is the whole point of this
 * control, so it is read off the raw selections instead, the same way
 * `PaneLens`'s own headline does.
 */
const scoredIds = computed(() => {
  const ids = [
    ...props.layers.demographic.value,
    ...props.layers.economic.value,
    ...props.layers.housing.value,
    ...props.layers.equity.value,
    ...props.layers.transportation.value,
    ...props.layers.internal.value,
  ]
  if (props.layers.contaminationChoropleth.value) ids.push('contamination')
  return ids
})

/** `query.scoring.value`, by id — the live weight and direction for every
 *  scored id EXCEPT the precomputed index, which that computed excludes. */
const scoringById = computed(() => new Map(props.query.scoring.value.map(l => [l.layerId, l])))

/** One `framing.layers` entry. The index carries no weight of its own, since
 *  it never entered the formula — a nominal 5 and its registry direction,
 *  the same fallback the scoring engine gives any layer nobody has weighed. */
function scoredEntry(layerId: string): { layerId: string; weight: number; direction?: string } {
  const live = scoringById.value.get(layerId)
  const weight = live?.weight ?? 5
  const direction = live?.direction ?? LAYER_REGISTRY[layerId]?.direction
  return { layerId, weight, ...(direction ? { direction } : {}) }
}

/** Point, line and state overlays that are on. */
const pointIds = computed(() => props.layers.points.value)
/** Contamination site layers ("All Individual Sites" and friends) that are
 *  on — drawn, but never part of any score. */
const siteIds = computed(() =>
  props.layers.definitions.contamination.filter(l => l.visible).map(l => l.id),
)

/** Everything drawn, in the order a reader would read it off the map. */
const drawnIds = computed(() => [...scoredIds.value, ...pointIds.value, ...siteIds.value])
const hasDrawn = computed(() => drawnIds.value.length > 0)

/** A drawn layer's own name: the library's manifest first (county, then
 *  point/line/state), then the contamination site's own name, then the
 *  public registry — the same order `PaneLens` reads a name in. */
function nameOf(id: string): string {
  return (
    props.layers.internalDefinitions.value.find(d => d.id === id)?.name ??
    props.layers.pointDefinitions.value.find(d => d.id === id)?.name ??
    props.layers.definitions.contamination.find(d => d.id === id)?.name ??
    LAYER_REGISTRY[id]?.name ??
    id
  )
}

/** The name field's prefill: what is drawn, named — "Data centers
 *  (FracTracker)" for one layer, several joined for more than one. */
const suggestedName = computed(() => drawnIds.value.map(nameOf).join(' · '))

const canSave = computed(() => !!name.value.trim() && !saving.value)

function reveal(): void {
  name.value = suggestedName.value
  error.value = ''
  formOpen.value = true
}

function cancel(): void {
  formOpen.value = false
  name.value = ''
  error.value = ''
}

async function save(): Promise<void> {
  const trimmed = name.value.trim()
  if (!trimmed || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const framing: SetFraming = {
      layers: scoredIds.value.map(scoredEntry),
      filters: props.query.filters.value.map(f => ({ ...f })),
      limit: props.query.limit.value,
      regionStates: [...props.query.regionStates.value],
      pointLayers: pointIds.value.map(id => ({ id, name: nameOf(id) })),
      siteLayers: [...siteIds.value],
      viewport: props.layers.viewport.value,
      focus: props.focus ?? null,
    }
    made.value = await createWorkingSet({ name: trimmed, layers: [...drawnIds.value], framing })
    formOpen.value = false
  } catch (err) {
    error.value = friendlyError(err, 'That working set could not be saved.')
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.save-as-set {
  margin-top: 4px;
}

.save-as-set-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.save-as-set-label {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.save-as-set-input {
  font: inherit;
  font-size: 13px;
  padding: 4px 8px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.save-as-set-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.save-as-set-error {
  color: var(--blo-orange-deep, #e65100);
}

.save-as-set-done {
  color: var(--blo-ink);
}
</style>

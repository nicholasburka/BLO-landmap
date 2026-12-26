<template>
  <!-- Nothing at all without a session, and nothing while the set reads are
       in flight: a control that offered "Start a set from this map" to a
       logged-out visitor would be offering them a page they cannot open, and
       one that flips its own label a beat after painting is DP-A9.11's "Log
       in" flash with different words. -->
  <!-- `made` keeps the line up: a reader who saves an index and then switches
       a layer off has still saved it, and the sentence with "Open set" and
       "Show on map" in it is the only place the saving is reported. -->
  <div v-if="internalUser && ready && (hasIndex || made)" class="save-as-index">
    <p v-if="made" class="save-as-index-done blo-type-meta" data-testid="save-as-index-done">
      Saved as {{ made.label }} on {{ made.setName }}
      <span class="save-as-index-sep" aria-hidden="true"> · </span>
      <RouterLink :to="setWorkspaceHref(made.slug)" data-testid="save-as-index-open">Open set</RouterLink>
      <span class="save-as-index-sep" aria-hidden="true"> · </span>
      <button
        type="button"
        class="blo-act"
        data-testid="save-as-index-draw"
        :disabled="drawing"
        @click="draw"
      >{{ drawing ? 'Drawing…' : 'Show on map' }}</button>
    </p>

    <form v-else-if="formOpen" class="save-as-index-form" data-testid="save-as-index-form" @submit.prevent="save">
      <label class="save-as-index-label" for="save-as-index-name-input">Name this index</label>
      <input
        id="save-as-index-name-input"
        v-model="name"
        type="text"
        maxlength="120"
        class="save-as-index-input"
        data-testid="save-as-index-name"
      />
      <!-- The one thing this form must say out loud. A weighting and a
           threshold look alike on the map — both change which counties are
           dark — but only one of them is in the column: an index is a score
           over every county, and a filter is a question about which counties
           to look at. A reader who had excluded 2,000 counties and saved
           "their" index would be citing a number that never knew about it. -->
      <p v-if="hasFilters" class="save-as-index-note blo-type-meta" data-testid="save-as-index-filters">
        Filters are not saved in an index.
      </p>
      <span class="save-as-index-actions">
        <button
          type="submit"
          class="blo-act blo-act--write"
          data-testid="save-as-index-save"
          :disabled="!canSave"
        >{{ saving ? 'Saving…' : 'Save' }}</button>
        <button
          type="button"
          class="blo-act"
          data-testid="save-as-index-cancel"
          :disabled="saving"
          @click="cancel"
        >Cancel</button>
      </span>
      <p v-if="error" role="alert" class="save-as-index-error blo-type-meta" data-testid="save-as-index-error">
        {{ error }}
      </p>
    </form>

    <button
      v-else
      type="button"
      class="blo-act"
      data-testid="save-as-index"
      @click="reveal"
    >{{ current ? `Save as an index on ${current.name}` : 'Start a set from this map' }}</button>
  </div>
</template>

<script setup lang="ts">
/**
 * "Save as an index", wherever the weights are (DP-D2, review move 4).
 *
 * A reader can weigh broadband against hospitals on the public map and watch
 * the ranking re-rank live — and then has nothing to keep it with. The
 * weighting lives for as long as the tab does. Meanwhile the set page has an
 * `IndexWeightEditor` that writes a stored column through
 * `POST /api/working-sets/:slug/composite`, reachable only by first making a
 * set, adding the layers to it, and rebuilding the weighting a second time in
 * a different control. Move 4's rule is one verb in both places: **the verb
 * that keeps a weighting appears wherever weights are shown.**
 *
 * So this is the same route, pressed from the map, and it is deliberately the
 * same OBJECT: a stored column on the current set, with an
 * `infrastructure-access-index` style id, drawn as `internal-<set>~<column>`.
 * Not a new kind of saved thing — the library already has too many — which is
 * why "Show on map" selects the column's own layer rather than leaving the map
 * exactly as it was and calling that success.
 *
 * ## Where it appears, and when
 *
 * Under "What's in this score": the public map's Lens legend, and a pane's
 * Lens. Both read the breakdown of a composite, so both are already where a
 * reader is looking at a weighting. It renders only with **two or more scored
 * layers**, which is the same gate the breakdown itself uses and the same one
 * the route enforces — over one layer an index is that layer rescaled, and
 * the server says so in those words.
 *
 * ## The terms are the map's, not a form's
 *
 * `query.scoring` is the live scoring query: every scored layer with the
 * weight and direction the choropleth is currently painted under, the
 * precomputed index and the shaded state layers already excluded (neither can
 * be a term — one IS a score, the other has no county values). Reading it
 * rather than re-collecting weights is what makes the saved column the thing
 * the reader was looking at. Filters are not terms and are not sent; the form
 * says so when any are set.
 *
 * ## The two paths
 *
 * With a current set, the index goes onto it. With none, the control offers
 * to start one first — `startFromThis`, the one creation path in the app, so
 * the draft is private by default (DP-B1) and the reader is working in it
 * afterwards — and then saves the index on what it made. One press, two
 * writes, because "save this weighting" is one intention.
 *
 * A term the set does not name is refused by the route, in a sentence that
 * tells the reader to add it first. Rather than show that to somebody who has
 * just pressed Save over a map they built, the missing layers are added
 * through `useCurrentSet.addLayers` — the one writer, which adopts the
 * dataset behind each layer (DP-A1) — and the index is then saved. Every
 * other refusal is shown as its own sentence, word for word.
 */
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { useCurrentSet } from '@/composables/useCurrentSet'
import { drawnLayerIdsOf, framingOf, layerNameOf } from '@/composables/useMapState'
import type { MapLayerState, MapQueryState } from '@/composables/useMapState'
import type { MapFocus } from '@/lib/mapDeepLinks'
import { invalidateInternalManifest } from '@/lib/internalLayers'
import { runComposite, setWorkspaceHref, type CompositeTerm } from '@/lib/workingSets'
import { friendlyError } from '@/lib/errors'

const props = withDefaults(
  defineProps<{
    /** The same `MapLayerState` the canvas draws from. */
    layers: MapLayerState
    /** The same `MapQueryState`: the live weights and directions ARE the
     *  index's terms. */
    query: MapQueryState
    /** MW-2's record this map was opened on, forwarded into the framing of a
     *  set started from here. */
    focus?: MapFocus | null
  }>(),
  { focus: null },
)

const { internalUser } = useAuth()
const { current, ready, load, addLayers, holdsLayer, startFromThis, refresh } = useCurrentSet()

/* Idempotent, and a no-op for a logged-out reader. Both surfaces that mount
   this also mount the current-set bar, which loads the same singleton — this
   is here so the control is not silently dependent on that. */
onMounted(() => void load())

const formOpen = ref(false)
const name = ref('')
const saving = ref(false)
const drawing = ref(false)
const error = ref('')
const made = ref<{ label: string; slug: string; setName: string; layerId: string } | null>(null)

/**
 * The index's terms: every scored layer, with its weight and its direction.
 *
 * A `~measure` or a roll-up term is sent as it stands — the server resolves
 * it through its owning dataset (53cee90) — so a reader who weighed
 * "hospitals per 10k" gets an index over that reading and not over its
 * parent.
 */
const terms = computed<CompositeTerm[]>(() =>
  props.query.scoring.value.map(layer => ({
    layer: layer.layerId,
    weight: layer.weight,
    direction: layer.direction ?? 'higher_better',
  })),
)

/** Two or more, or there is no index to save. The same rule the legend's
 *  breakdown appears under, and the same one the route enforces. */
const hasIndex = computed(() => terms.value.length >= 2)

const hasFilters = computed(() => props.query.filters.value.length > 0)

/** The terms by name, as a reader would say them: "Broadband, hospitals and
 *  water". The prefill, and nothing else — the reader can type over it. */
const suggestedName = computed(() => {
  const names = terms.value.map(term => layerNameOf(props.layers, term.layer))
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
})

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

/**
 * The set this index goes on — starting one from this map when there is none.
 *
 * The draft is named from what is DRAWN rather than from the index's own
 * name: a set is a question ("Infrastructure access"), an index is one answer
 * in it, and giving both the same words makes the set page read as if it held
 * one thing. `drawnLayerIdsOf` and `framingOf` are the same two readers
 * "Save as a private set" uses, so a set started here holds exactly what a set saved
 * there would.
 */
async function setForIndex(): Promise<{ slug: string; name: string }> {
  const existing = current.value
  if (existing) return { slug: existing.slug, name: existing.name }
  const drawn = drawnLayerIdsOf(props.layers)
  const draft = await startFromThis({
    name: drawn.map(id => layerNameOf(props.layers, id)).join(' · '),
    layers: [...drawn],
    framing: framingOf(props.layers, props.query, props.focus ?? null),
  })
  return { slug: draft.slug, name: draft.name }
}

async function save(): Promise<void> {
  const label = name.value.trim()
  if (!label || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const set = await setForIndex()
    // An index over a layer the set does not name is refused, and rightly:
    // it would not be the question the set is asking. Adding them first is
    // the same press the layer row's "Add to set" is.
    const missing = terms.value.map(term => term.layer).filter(id => !holdsLayer(id))
    if (missing.length) {
      await addLayers(
        missing,
        missing.map(id => layerNameOf(props.layers, id)),
      )
    }
    const run = await runComposite(set.slug, { label, terms: terms.value })
    made.value = { label: run.label || label, slug: set.slug, setName: set.name, layerId: run.layerId }
    formOpen.value = false
    // The set's derived count has changed, so the bar's "holds" line has too.
    void refresh()
  } catch (err) {
    error.value = friendlyError(err, 'That index could not be saved.')
  } finally {
    saving.value = false
  }
}

/**
 * Draw the column that was just saved, on this map.
 *
 * Two steps and in this order, the same pair the set page's own save takes:
 * the manifest is re-read (the layer did not exist a moment ago, and
 * `toggle.internal` refuses an id the manifest does not carry), and then the
 * layer goes on. Never gated on the canvas being styled — a press has to do
 * something, and `isStyleLoaded()` is false for a while after a map can be
 * clicked (2660bb1).
 */
async function draw(): Promise<void> {
  const saved = made.value
  if (!saved?.layerId || drawing.value) return
  drawing.value = true
  try {
    invalidateInternalManifest()
    await props.layers.reload()
    props.layers.toggle.internal(saved.layerId)
  } finally {
    drawing.value = false
  }
}
</script>

<style scoped>
.save-as-index {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--blo-cream-divider, #e0d9ca);
}

.save-as-index-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.save-as-index-label {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.save-as-index-input {
  font: inherit;
  font-size: 13px;
  padding: 4px 8px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.save-as-index-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.save-as-index-note {
  margin: 0;
  color: var(--blo-stone, #6b6560);
}

.save-as-index-error {
  color: var(--blo-orange-deep, #e65100);
}

.save-as-index-done {
  margin: 0;
  color: var(--blo-ink);
}

.save-as-index-sep {
  color: var(--blo-stone-soft, #9a948e);
}
</style>

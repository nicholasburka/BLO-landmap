<template>
  <aside
    class="pane-lens blo-panel blo-panel--reference"
    data-testid="pane-lens"
    aria-label="What this map is showing"
  >
    <p class="blo-type-section">On this map</p>
    <p class="blo-type-item pane-lens-headline" data-testid="pane-lens-headline">{{ headline }}</p>

    <!-- The legend for what is DRAWN. A point, line or state layer is its own
         colour and its own count — there is no gradient to read — so it gets
         a swatch and the number of things on the map. -->
    <ul v-if="drawnRows.length" class="pane-lens-drawn" data-testid="pane-lens-drawn">
      <li
        v-for="row in drawnRows"
        :key="row.id"
        class="pane-lens-drawn-row"
        data-testid="pane-lens-drawn-row"
      >
        <span
          class="pane-lens-swatch"
          data-testid="pane-lens-swatch"
          :style="{ background: row.color }"
        />
        <span class="pane-lens-drawn-name">{{ row.name }}</span>
        <span v-if="row.count" class="blo-type-meta" data-testid="pane-lens-count">{{ row.count }}</span>
      </li>
    </ul>

    <!-- The scored half, which IS a gradient, read by the same component the
         public map's Lens uses. Absent when nothing is scored, which after
         MW-4 is the normal state of a pane opened on a point layer. -->
    <LensLegend
      v-if="hasScored"
      class="pane-lens-legend"
      data-testid="pane-lens-legend"
      :selected-demographic-layers="layers.demographic.value"
      :selected-economic-layers="layers.economic.value"
      :selected-housing-layers="layers.housing.value"
      :selected-equity-layers="layers.equity.value"
      :selected-transportation-layers="layers.transportation.value"
      :selected-internal-layers="layers.internal.value"
      :show-contamination-choropleth="layers.contaminationChoropleth.value"
      :layer-directions="query.directions.value"
      :layer-weights="query.weights.value"
      :has-active-filters="query.filters.value.length > 0"
    />

    <!-- What to draw next. A disclosure rather than a tab strip: the Lens on
         the public map has three tabs because it has three KINDS of thing to
         say; here there are two, and one of them is only reached on purpose. -->
    <button
      type="button"
      class="blo-act pane-lens-disclose"
      data-testid="pane-lens-layers-toggle"
      :aria-expanded="layersOpen"
      @click="layersOpen = !layersOpen"
    >{{ layersOpen ? 'Hide layers' : 'Show layers' }}</button>

    <div v-if="layersOpen" class="pane-lens-layers" data-testid="pane-lens-layers">
      <div class="pane-lens-index">
        <p class="blo-type-section">Index</p>
        <label class="pane-lens-index-row">
          <input
            type="checkbox"
            data-testid="pane-lens-index"
            :checked="indexOn"
            @change="toggleIndex"
          />
          <span>{{ indexName }}</span>
        </label>
      </div>

      <SetLayerList
        v-if="libraryIds.length"
        :layers="layers"
        :ids="libraryIds"
        heading="The library"
      />

      <button
        type="button"
        class="blo-act pane-lens-disclose"
        data-testid="pane-lens-public-toggle"
        :aria-expanded="publicOpen"
        @click="publicOpen = !publicOpen"
      >{{ publicOpen ? 'Hide public layers' : 'Public layers' }}</button>

      <SetLayerList
        v-if="publicOpen"
        :layers="layers"
        :ids="publicIds"
        heading="Public layers"
      />
    </div>

    <!-- MW-5: the pane leads toward saving and continuing this as a working
         set, never toward the public map — see SaveAsSetControl's own
         docblock for what gets saved. -->
    <SaveAsSetControl :layers="layers" :query="query" :focus="focus" />
  </aside>
</template>

<script setup lang="ts">
/**
 * What a library pane's map is showing, and what else it could show (MW-4).
 *
 * The public map's Lens is three tabs, a Save view, a "What is this?" and a
 * walkthrough entry, because it is the chrome of a destination. A pane inside
 * a library page is not a destination: the page around it already says what
 * the subject is, and the reader got here by pressing "Show on map" on
 * something. So this is the two things that do not survive the trip —
 *
 *  - **what is drawn, named.** The Lens decided that from scored county
 *    layers alone, which is why a pane full of data centers announced
 *    "SHOWING BLO LIVABILITY INDEX": the thing the reader asked for was not
 *    a kind of layer the headline could see. Here the drawn layers come
 *    first, and the index is named only when the index is actually on.
 *  - **the library's other layers**, so the view can become an exploration
 *    rather than one answer. That is the direction Nick decided this leads:
 *    towards a working set, not towards the public map.
 *
 * Deliberately NOT here: "Save view" (a saved view is the public map's
 * object; a pane's answer is a working set, which is MW-5) and "What is
 * this?" (the welcome overlay belongs to `/`).
 *
 * Every layer name is read from the manifest this map already holds. Nothing
 * internal is written down in here — the bundle-leak gate forbids it, and a
 * list of names in a component would be stale the day a dataset is added.
 */
import { computed, ref } from 'vue'
import LensLegend from '@/components/LensLegend.vue'
import SetLayerList from '@/components/SetLayerList.vue'
import SaveAsSetControl from '@/components/SaveAsSetControl.vue'
import type { MapLayerState, MapQueryState } from '@/composables/useMapState'
import type { MapFocus } from '@/lib/mapDeepLinks'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import {
  DEMOGRAPHIC_LAYERS,
  ECONOMIC_LAYERS,
  HOUSING_LAYERS,
  EQUITY_LAYERS,
  TRANSPORTATION_LAYERS,
} from '@/config/layerConfig'

const props = withDefaults(
  defineProps<{
    /** The same `MapLayerState` the canvas draws from — one source of truth,
     *  and the same object for the life of the pane. */
    layers: MapLayerState
    /** The same `MapQueryState`, for the legend's weights and directions. */
    query: MapQueryState
    /** MW-2's record this pane was opened on, forwarded into
     *  `SaveAsSetControl` so a set made from here remembers it too. */
    focus?: MapFocus | null
  }>(),
  { focus: null },
)

/** The precomputed index — the one layer that is a switch rather than a row,
 *  because it is what the public map means by "no query". */
const INDEX_ID = 'combined_scores_v2'
/** Its predecessor, still selectable by a saved view. Named here only so the
 *  public list does not offer two controls for one choropleth. */
const OLD_INDEX_ID = 'combined_scores'

const layersOpen = ref(false)
/** The public categories start collapsed: a reader in the library is here for
 *  the library's layers, and thirty rows of national metrics on top of them
 *  is a panel taller than the map. */
const publicOpen = ref(false)

const indexName = computed(() => LAYER_REGISTRY[INDEX_ID]?.name ?? INDEX_ID)

/** Is the index DRAWN — selected, and with a choropleth to draw it on. Both
 *  halves, because MW-4's whole point is that the headline must not name a
 *  layer the canvas is not painting. */
const indexOn = computed(
  () => props.layers.demographic.value.includes(INDEX_ID) && props.layers.diversityChoropleth.value,
)

/** The same toggle the public map's own index checkbox calls: it maintains
 *  `diversityChoropleth` from the selection, so one press moves both. */
function toggleIndex(): void {
  props.layers.toggle.demographic(INDEX_ID)
}

interface DrawnRow {
  id: string
  name: string
  color: string
  /** "128 points", once the features have landed. */
  count: string
}

/** The default swatch for a layer whose manifest declares no colour — the
 *  same fallback `SetLayerList` uses, so one layer is one colour everywhere. */
const FALLBACK = '#6b7280'

const drawnRows = computed<DrawnRow[]>(() =>
  props.layers.points.value.map(id => {
    const definition = props.layers.pointDefinitions.value.find(l => l.id === id)
    const collection = props.layers.pointData.value[id]
    const total = collection?.count ?? collection?.features.length ?? null
    const noun = definition?.geometry === 'line' ? 'line' : definition?.geometry === 'state' ? 'state' : 'point'
    return {
      id,
      name: definition?.name ?? id,
      color: definition?.color ?? FALLBACK,
      count: total == null ? '' : `${total.toLocaleString()} ${noun}${total === 1 ? '' : 's'}`,
    }
  }),
)

/** Everything scored, in the order the legend reads it. */
const scoredIds = computed(() => [
  ...props.layers.demographic.value,
  ...props.layers.economic.value,
  ...props.layers.housing.value,
  ...props.layers.equity.value,
  ...props.layers.transportation.value,
  ...props.layers.internal.value,
])

const hasScored = computed(
  () => scoredIds.value.length > 0 || props.layers.contaminationChoropleth.value,
)

/** A scored layer by name: the library's own first, then the registry's. */
function scoredName(id: string): string {
  return (
    props.layers.internalDefinitions.value.find(l => l.id === id)?.name ??
    LAYER_REGISTRY[id]?.name ??
    id
  )
}

/**
 * One line naming what is on the map: the drawn layers, then the scored ones.
 *
 * The index can only appear through `scoredIds`, which holds it only while it
 * is selected — so "BLO Livability Index" is in this line exactly when the
 * index is drawn, and there is no default to fall back to. A map with nothing
 * on it says so instead of naming the thing it would have drawn.
 */
const headline = computed(() => {
  const names = [...drawnRows.value.map(row => row.name), ...scoredIds.value.map(scoredName)]
  if (props.layers.contaminationChoropleth.value) names.push('Contamination')
  return names.length ? names.join(' · ') : 'Nothing drawn yet'
})

/** The library's drawable layers, from the manifest this map already
 *  fetched: county layers that can be scored, then the drawn geometries. */
const libraryIds = computed(() => [
  ...props.layers.internalDefinitions.value.map(l => l.id),
  ...props.layers.pointDefinitions.value.map(l => l.id),
])

/** The public map's own layers, in the order it lists them, minus the index
 *  — which has its own switch above, and must not be two controls. */
const publicIds = [
  ...DEMOGRAPHIC_LAYERS,
  ...ECONOMIC_LAYERS,
  ...HOUSING_LAYERS,
  ...EQUITY_LAYERS,
  ...TRANSPORTATION_LAYERS,
]
  .map(l => l.id)
  .filter(id => !!LAYER_REGISTRY[id] && id !== INDEX_ID && id !== OLD_INDEX_ID)
</script>

<style scoped>
/* Bottom-left over the canvas, the width of the public map's Lens. The pane's
   `overlay` slot does the positioning (MapPane's `.pane-overlay`); this is
   only how the panel itself reads. */
.pane-lens {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 8px 10px;
  font-feature-settings: "tnum";
}

.pane-lens-headline {
  /* `.blo-type-item` is 17px, which is the size for a row in a page. Over a
     map, in a 288px panel, the headline is the one line that must not wrap
     three times — so it keeps the weight and the colour and comes down to
     the size the map's own chrome reads at. */
  font-size: 14px;
  overflow-wrap: anywhere;
}

.pane-lens-drawn {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.2rem;
}

.pane-lens-drawn-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: var(--blo-text-meta);
}

.pane-lens-drawn-name {
  overflow-wrap: anywhere;
}

.pane-lens-swatch {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  flex: none;
  border: 1px solid rgba(0, 0, 0, 0.15);
}

.pane-lens-legend {
  padding-top: 2px;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.pane-lens-disclose {
  align-self: flex-start;
}

.pane-lens-layers {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.pane-lens-index-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
  font-size: var(--blo-text-meta);
}

/* The two lists inside the disclosure are already inside a panel: a second
   border and a second background would draw a box in a box. */
.pane-lens-layers :deep(.set-layers-panel) {
  padding: 0;
  background: none;
  border: none;
  box-shadow: none;
  backdrop-filter: none;
}
</style>

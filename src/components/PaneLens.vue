<template>
  <aside
    class="pane-lens blo-panel blo-panel--reference"
    data-testid="pane-lens"
    aria-label="What this map is showing"
  >
    <!-- DP-B5: which set this reader is working in, so an Add on a layer row
         below names it. The first row of the pane's own panel, which is what
         every one of the six pane hosts mounts in `MapPane`'s overlay slot —
         so the bar reaches all of them without editing six views, and it
         sits where the reader already reads "what this map is showing".

         No `startFrom` and no `scratchLayers`: `SaveAsSetControl` at the
         bottom of this panel is already the pane's "turn this into a set",
         with a name field, and two controls for one decision is the thing
         DW-5 took out of this file. The scratch is still WRITTEN (below) —
         what a pane does not need is a second button for saving it.

         DP-A9.11's rule: the bar renders nothing at all while `/api/me` is
         unanswered, so there is no flash of "Not working in a set". -->
    <CurrentSetBar class="pane-lens-set" testid="pane-current-set" />

    <!-- DW-5: the public map's own header, fed from this pane's state. The
         pane had its own headline, which is how it came to say something
         different from the Lens about the same map; what it keeps is WHAT it
         feeds in — the drawn layers, then the scored ones, and never a
         default the canvas is not painting (MW-4). -->
    <LensHeader
      class="pane-lens-header"
      data-testid="pane-lens-headline"
      :scoring-chips="scoringChips"
      :active-filters="query.filters.value"
      :limit="query.limit.value"
      :default-layer-name="scoredHeadline"
      :point-layer-names="drawnNames"
      :can-clear="false"
      :can-what-is-this="false"
    />

    <!-- The legend for what is DRAWN. A point, line or state layer is its own
         colour and its own count — there is no gradient to read — so it gets
         a swatch, when its data is from, and the number of things on the map. -->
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
        <!-- DW-8: a drawn layer's vintage, in the one place the pane names it
             with room for the sentence. -->
        <span
          v-if="row.when"
          class="blo-type-meta pane-lens-when"
          data-testid="pane-lens-when"
        >{{ row.when }}</span>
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
      :no-data-count="layers.noData.value.size"
    />

    <!-- DP-D2 (review move 4): one verb for keeping a weighting, in both the
         places a weighting is shown. Under the legend here for the same
         reason it is under the legend on the public map — that is where
         "what's in this score" is read — and it renders nothing with fewer
         than two scored layers, which is a pane's normal state. -->
    <SaveAsIndexControl :layers="layers" :query="query" :focus="focus" />

    <!-- RU-3: the county one of these overlays is narrowed to, and the way
         out. Under the legend because the legend is where a reader asks what
         the map currently is. -->
    <CountyFilterChip :layers="layers" />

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

      <!-- DP-C3 placement 2: one browser where "The library" and a collapsed
           "Public layers" used to be two lists. The public layers are rows
           inside their own topic groups now, with the "Public map" chip as
           the sub-filter — so a reader asking what we have on water gets one
           answer and not two. -->
      <LayerBrowser
        surface="pane"
        density="compact"
        search-label="Search layers"
        :layers="browserLayers"
        :selected="selectedIds"
        :rollup-rows="layers.drawnRows.value"
        data-testid="pane-layer-browser"
        @toggle="onToggle"
        @set-view="setView"
      />
    </div>

    <!-- MW-5: the pane leads toward saving and continuing this as a working
         set, never toward the public map — see SaveAsSetControl's own
         docblock for what gets saved. -->
    <SaveAsSetControl
      :layers="layers"
      :query="query"
      :focus="focus"
      @draft-made="scratch.clear()"
    />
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
 *    a kind of layer the headline could see. DW-5 mounts that same
 *    `LensHeader` here rather than a second headline beside it — the fix was
 *    never in the markup, it was in WHAT IS FED IN: the drawn layers come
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
import CurrentSetBar from '@/components/CurrentSetBar.vue'
import LensHeader from '@/components/LensHeader.vue'
import LensLegend from '@/components/LensLegend.vue'
import LayerBrowser from '@/components/LayerBrowser.vue'
import CountyFilterChip from '@/components/CountyFilterChip.vue'
import SaveAsSetControl from '@/components/SaveAsSetControl.vue'
import SaveAsIndexControl from '@/components/SaveAsIndexControl.vue'
import type { MapLayerState, MapQueryState } from '@/composables/useMapState'
import type { MapFocus } from '@/lib/mapDeepLinks'
import { useScratch } from '@/composables/useScratch'
import { scoringChipsOf } from '@/lib/lensHeader'
import { rowDatesOf } from '@/lib/layerRow'
import { mapBrowserLayers, type BrowserLayer, type PublicChannel } from '@/lib/layerBrowser'
import { LAYER_REGISTRY } from '@/config/layerRegistry'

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

/**
 * DP-B4: this pane's scratch — one auto-saved document per profile for the
 * `pane` surface, overwritten in place.
 *
 * Written, never restored here. A pane is always opened ON something — a
 * dataset's "Show on map", a record, a county — and `useShowOnMap` pushes
 * that selection in; replacing it with yesterday's scratch would be the
 * pane ignoring the press that opened it. The URL-wins rule has the same
 * shape and the public map is where it bites, so that is where the restore
 * lives (`Map.vue`).
 *
 * `enabled` is the session check alone: this component only exists inside a
 * pane a logged-in reader opened, and the pane's own state is applied before
 * it mounts.
 *
 * Cleared when `SaveAsSetControl` below makes a draft: the work has become
 * something, and a scratch left behind would shadow it.
 */
const scratch = useScratch({
  surface: 'pane',
  layers: props.layers,
  query: props.query,
  focus: () => props.focus ?? null,
})

/** The precomputed index — the one layer that is a switch rather than a row,
 *  because it is what the public map means by "no query". */
const INDEX_ID = 'combined_scores_v2'
/* Its predecessor is kept out of the browser's rows the same way, and both
   ids now live in one place (`layerBrowser`'s `INDEX_LAYER_IDS`) — they were
   written out in three components, and the public list offering two controls
   for one choropleth is the defect that list was guarding against. */

const layersOpen = ref(false)
/* DP-C3: `publicOpen` went with the second list. The public layers are rows
   inside their own topic groups, and the browser's own groups start collapsed
   — so the panel is still the size of its answer without a reader having to
   know that "Public layers" was a disclosure and "The library" was not. */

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
  /** DW-8: "Data from 2022" / "As of November 2026". '' when the layer's
   *  manifest says nothing about its dates, which 12 of 14 currently do. */
  when: string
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
      when: definition ? rowDatesOf(definition).when : '',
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

/** The drawn layers by name, in the order they were switched on — what
 *  `LensHeader` calls `pointLayerNames` and names first. */
const drawnNames = computed(() => drawnRows.value.map(row => row.name))

/**
 * What is SCORED, named — the half `LensHeader` takes as its
 * `defaultLayerName`.
 *
 * The public map passes a default there ("BLO Livability Index") because its
 * index is always under whatever else is on. A pane's is not: the index can
 * only appear through `scoredIds`, which holds it exactly while it is
 * selected, so a pane that is drawing nothing says "nothing yet" rather than
 * naming the layer it would have drawn. That is MW-4's defect, and feeding
 * the shared header is what keeps it fixed.
 */
const scoredHeadline = computed(() => {
  const names = scoredIds.value.map(scoredName)
  if (props.layers.contaminationChoropleth.value) names.push('Contamination')
  if (names.length) return names.join(' · ')
  return drawnNames.value.length ? '' : 'nothing yet'
})

/** The pane's scoring query as chips, by the same reading the public map
 *  uses — with this map's own manifest as the name source, because a pane
 *  may be naming a layer the shared registry has not been handed (P6-10). */
const scoringChips = computed(() =>
  scoringChipsOf(props.layers.all.value, props.query.directions.value, scoredName),
)

/**
 * Everything this pane can draw, as the browser lists it (DP-C2).
 *
 * The library's own layers first, from the manifest this map already
 * fetched — nothing internal is written down in here, which is the
 * bundle-leak rule and also the reason a list in a component would be stale
 * the day a dataset is added. The public layers follow; the taxonomy, not
 * this order, decides what reads where.
 *
 * DP-C5: a working set's saved composite does not appear. `withoutSavedViews`
 * takes it out inside the browser, which is where the rule belongs — it was
 * a "Working sets" heading in this panel's old library list, between two
 * datasets, with nothing to tell a reader it was a thing somebody saved
 * rather than a thing the library holds. It stays on the set that owns it.
 */
const browserLayers = computed<BrowserLayer[]>(() =>
  mapBrowserLayers(
    props.layers.internalDefinitions.value,
    props.layers.pointDefinitions.value,
    FALLBACK,
  ),
)

/** Everything on, in one list — the browser takes one. */
const selectedIds = computed<string[]>(() => {
  const out = [
    ...props.layers.demographic.value,
    ...props.layers.economic.value,
    ...props.layers.housing.value,
    ...props.layers.equity.value,
    ...props.layers.transportation.value,
    ...props.layers.internal.value,
  ]
  for (const [id, row] of Object.entries(props.layers.drawnRows.value)) {
    if (row.on) out.push(id)
  }
  return out
})

/** The channel each row goes down, by id — from the same list the browser
 *  renders, so a row cannot be listed and unroutable. */
const channelOf = computed(() => {
  const out = new Map<string, string>()
  for (const layer of browserLayers.value) {
    if (layer.channel) out.set(layer.row.id, layer.channel)
  }
  return out
})

/** The same toggles the public map calls — a county layer scores, a drawn
 *  layer draws, and the two go down different paths in the state. */
function onToggle(layerId: string): void {
  const channel = channelOf.value.get(layerId)
  if (!channel) return
  if (channel === 'internal') return props.layers.toggle.internal(layerId)
  // RU-3: one checkbox, whichever view the row is in. With no roll-ups this
  // is `toggle.points` exactly as it always was.
  if (channel === 'drawn') return props.layers.toggle.drawnRow(layerId)
  props.layers.toggle[channel as PublicChannel](layerId)
}

/** RU-3: the switch on a drawn layer's row. */
function setView(layerId: string, view: 'points' | 'county'): void {
  props.layers.toggle.drawnRowView(layerId, view)
}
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

/* DP-B5: the bar is one slim line above the headline, and brings no box of
   its own — a border here would draw a second frame inside the panel. */
.pane-lens-set {
  padding-bottom: 2px;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
}

/* DW-5: `LensHeader` brings its own type — the display face at 14px, which
   is the size the map's own chrome reads at — so the pane only says where it
   sits. Its own `gap` would double this panel's; it has one. */
.pane-lens-header {
  gap: 4px;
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

/* True, and never the point: the size and colour are `.blo-type-meta`'s. */
.pane-lens-when {
  white-space: nowrap;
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

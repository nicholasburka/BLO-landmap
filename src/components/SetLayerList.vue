<template>
  <!-- P9-2: the public map's layer-by-layer display and toggling, scoped to
       one working set. DW-5: the ROW is now the public map's row as well —
       `LayerRow` at compact density — so a layer reads the same in a pane as
       it does in the Lens, year and description included. What stays here is
       what this list is for: which layers, in which order, under which
       heading, and which toggle each one goes down. -->
  <div class="set-layers-panel blo-panel blo-panel--reference" data-testid="set-layer-list-panel">
    <p class="set-layers-head">
      {{ heading }}
      <!-- DP-A3: until the manifest lands, every `internal-…` id the set
           names is unclassifiable — so the list used to say "not in the
           library any more" about seven live layers for five seconds on
           every load. A loading state, and never a raw id. -->
      <span v-if="pending" class="set-layers-loading" role="status" data-testid="set-layer-loading">
        Loading layers…
      </span>
    </p>
    <ul ref="list" class="set-layers" :class="{ 'set-layers--more': below }" data-testid="set-layer-list" @scroll.passive="countBelow">
    <!-- DW-1: Nick's shape for the pane's library list — one row per
         dataset, its measures nested and collapsed beneath it, composites
         gathered under their own "Indexes from sets" heading after the datasets.
         Nothing here is hidden or multiplied: `rows` below is unchanged, this
         only decides where each one renders. -->
    <template v-if="grouped">
      <template v-for="group in datasetGroups" :key="group.row.id">
        <li class="set-layer" data-testid="set-layer">
          <LayerRow
            v-if="group.row.known"
            density="compact"
            :can-add="!readonly"
            :layer="group.row.layer"
            :checked="group.row.on"
            :fixed="readonly || !!group.row.fixed"
            :rollup-view="readonly ? null : group.row.rollupView"
            @toggle="toggle(group.row)"
            @set-view="setView"
          >
            <!-- `.stop` so a press here never also reaches the row's own
                 checkbox — one control, one decision. -->
            <button
              v-if="group.measures.length"
              type="button"
              class="blo-act set-layer-measures-toggle"
              data-testid="set-layer-measures-toggle"
              :aria-expanded="isGroupOpen(group.row.id)"
              @click.stop="toggleGroup(group.row.id)"
            >{{ measuresLabel(group.measures.length) }}</button>
          </LayerRow>
          <span v-else-if="loading" class="set-layer-skeleton" data-testid="set-layer-skeleton" aria-hidden="true" />
          <span v-else class="set-layer-missing" data-testid="set-layer-missing">
            {{ group.row.id }} — not in the library any more
          </span>
        </li>
        <template v-if="group.measures.length && isGroupOpen(group.row.id)">
          <li
            v-for="measure in group.measures"
            :key="measure.id"
            class="set-layer set-layer--measure"
            data-testid="set-layer-measure-row"
          >
            <LayerRow
              v-if="measure.known"
              density="compact"
              :can-add="!readonly"
              :layer="measure.layer"
              :checked="measure.on"
              :fixed="readonly || !!measure.fixed"
              @toggle="toggle(measure)"
            />
            <span v-else-if="loading" class="set-layer-skeleton" data-testid="set-layer-skeleton" aria-hidden="true" />
            <span v-else class="set-layer-missing" data-testid="set-layer-missing">
              {{ measure.id }} — not in the library any more
            </span>
          </li>
        </template>
      </template>
      <template v-if="workingSetRows.length">
        <li class="blo-type-section" data-testid="set-layer-group-working-sets">Indexes from sets</li>
        <li v-for="row in workingSetRows" :key="row.id" class="set-layer" data-testid="set-layer">
          <LayerRow
            v-if="row.known"
            density="compact"
            :can-add="!readonly"
            :layer="row.layer"
            :checked="row.on"
            :fixed="readonly || !!row.fixed"
            @toggle="toggle(row)"
          />
          <span v-else-if="loading" class="set-layer-skeleton" data-testid="set-layer-skeleton" aria-hidden="true" />
          <span v-else class="set-layer-missing" data-testid="set-layer-missing">
            {{ row.id }} — not in the library any more
          </span>
        </li>
      </template>
    </template>
    <template v-else>
      <li v-for="row in rows" :key="row.id" class="set-layer" data-testid="set-layer">
        <!-- P9-6a: no checkbox while a formula is being previewed. Unchecking a
             term drops it from the scoring query while its slider still shows a
             weight, so the sliders would lie about what the map is. A term is
             taken out of a formula by dragging it to zero, which the editor
             labels "out" — one control per decision. -->
        <LayerRow
          v-if="row.known"
          density="compact"
          :can-add="!readonly"
          :layer="row.layer"
          :checked="row.on"
          :fixed="readonly || !!row.fixed"
          :rollup-view="readonly ? null : row.rollupView"
          @toggle="toggle(row)"
          @set-view="setView"
        />
        <span v-else-if="loading" class="set-layer-skeleton" data-testid="set-layer-skeleton" aria-hidden="true" />
        <span v-else class="set-layer-missing" data-testid="set-layer-missing">
          {{ row.id }} — not in the library any more
        </span>
      </li>
    </template>
    </ul>
    <!-- The list is as tall as the map leaves it, so it says when it goes on. -->
    <button v-if="below" type="button" class="set-layers-below" data-testid="set-layers-below" @click="scrollOn">
      {{ below }} more {{ below === 1 ? 'layer' : 'layers' }} <span aria-hidden="true">↓</span>
    </button>
    <!-- The scale those layers are drawn in, where a host has one to show. -->
    <slot />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { MapLayerState } from '@/composables/useMapState'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import LayerRow from '@/components/LayerRow.vue'
import { toFeatureRowLayer, toRowLayer, type RowLayer } from '@/lib/layerRow'
import {
  DEMOGRAPHIC_LAYERS,
  ECONOMIC_LAYERS,
  HOUSING_LAYERS,
  EQUITY_LAYERS,
  TRANSPORTATION_LAYERS,
} from '@/config/layerConfig'

const props = withDefaults(
  defineProps<{
    /** The same `MapLayerState` the canvas draws from — one source of truth. */
    layers: MapLayerState
    /** The layer ids the SET names, in the order it names them. */
    ids: string[]
    /**
     * Name the layers without offering to toggle them (P9-6a).
     *
     * For when something else already owns "is this layer in" — the weight
     * editor, whose sliders say so — and two controls for one decision would let
     * the list and the sliders disagree about the same map.
     */
    readonly?: boolean
    /**
     * What this list IS, in two or three words (MW-4).
     *
     * Defaults to "On this map", which is the truth when a set's layers are the
     * only list on screen. The pane's Lens shows two of these — the library's
     * drawable layers and the public categories — and two panels both headed
     * "On this map" would say that everything in both is drawn.
     */
    heading?: string
    /**
     * DW-1: Nick's shape for the pane's library list — one row per dataset,
     * its measures nested and collapsed beneath a disclosure, composites
     * gathered under their own "Indexes from sets" heading. Defaults to false:
     * the public categories list and a saved set's flat member list keep the
     * list this component has always drawn.
     */
    grouped?: boolean
    /**
     * DP-A3: the layer manifest has not arrived yet.
     *
     * An id this list cannot place is one of two completely different facts —
     * *the manifest has not landed* or *the library has lost it* — and before
     * this prop they read identically, so every load of the set page rendered
     * `internal-broadband-county — not in the library any more` seven times
     * for about five seconds. That is the most alarming sentence on the page,
     * about the layers that were about to draw.
     *
     * The host owns the answer, because this component is handed state and
     * fetches nothing: `MapLayerState` has no "loaded" flag, so the page that
     * awaits `loadInternalLayers()` is the only thing that knows. Defaults to
     * false, which is the old behaviour for every caller that has no idea —
     * a known-unknown id still reads as lost.
     */
    loading?: boolean
  }>(),
  { grouped: false, loading: false },
)

/** The default swatch for a drawn layer whose manifest declares no colour. */
const FALLBACK = '#6b7280'

/** What this panel is, in two words. It floats over the canvas now, so it
 *  cannot rely on the thing above it to say what it is. */
const heading = computed(() => props.heading ?? 'On this map')

type PublicCategory = 'demographic' | 'economic' | 'housing' | 'equity' | 'transportation'

/**
 * Which selection array each public layer actually lives in.
 *
 * Built from the CONFIG ARRAYS, not from the registry's `category` field,
 * because the two disagree and only this one decides anything: `applyQueryState`
 * routes a layer by searching these same arrays. `life_expectancy` is filed
 * `health` in the registry and sits in `DEMOGRAPHIC_LAYERS`, so trusting the
 * registry said "nothing here can toggle it" about a layer this map toggles
 * fine — measured: dragging its weight from 10 to 1 repainted 17% of the
 * canvas.
 *
 * A registry layer in no array at all is real and named, just not something
 * this list can switch — which is different again from one the library has
 * lost, and must not read the same.
 */
const CATEGORY_OF = new Map<string, PublicCategory>([
  ...DEMOGRAPHIC_LAYERS.map(l => [l.id, 'demographic'] as const),
  ...ECONOMIC_LAYERS.map(l => [l.id, 'economic'] as const),
  ...HOUSING_LAYERS.map(l => [l.id, 'housing'] as const),
  ...EQUITY_LAYERS.map(l => [l.id, 'equity'] as const),
  ...TRANSPORTATION_LAYERS.map(l => [l.id, 'transportation'] as const),
])

interface Row {
  id: string
  known: boolean
  /** DW-5: the row as `LayerRow` draws it — name, swatch, year, geometry,
   *  description, source, About/Data. Everything this component used to
   *  flatten by hand, flattened by `src/lib/layerRow.ts` instead. */
  layer: RowLayer
  on: boolean
  county: boolean
  /** A public registry layer's category, which is how it is toggled. */
  category: PublicCategory | null
  /** Real, named, and nothing here can turn it on or off. */
  fixed?: boolean
  /** DW-1: the dataset this row is a MEASURE of — undefined for a dataset's
   *  own row, a working-set composite, and every public layer. Grouped mode
   *  reads this to nest a measure under its dataset. */
  parent?: string
  /** DW-1: `'working-set'` for a composite column; undefined otherwise, which
   *  grouped mode treats the same as `'dataset'`. RU-2 adds `'rollup'`, which
   *  nests under its parent exactly as a measure does. */
  origin?: string
  /**
   * RU-3: which of a DRAWN layer's two views this row shows, or null when it
   * has no county view to switch to — which is every county layer, every
   * public layer, and a point layer the server publishes no roll-up for.
   */
  rollupView?: 'points' | 'county' | null
}

/** A row for a layer the library has lost: named, and sayable. */
function lostRow(id: string): Row {
  return {
    id,
    known: false,
    layer: { id, name: id, kind: 'scored' },
    on: false,
    county: false,
    category: null,
  }
}

const rows = computed<Row[]>(() =>
  props.ids.map(id => {
    const feature = props.layers.pointDefinitions.value.find(l => l.id === id)
    if (feature) {
      // RU-3: a drawn layer's row is ONE checkbox over two views. `drawnRows`
      // derives both from the selections the canvas is already drawing, so
      // this list never holds a second opinion about which view is on.
      const drawn = props.layers.drawnRows.value[id]
      return {
        id,
        known: true,
        // Only a drawn layer has a colour of its own. A county layer is a
        // ramp, which is the legend's to show.
        layer: { ...toFeatureRowLayer(feature), color: feature.color ?? FALLBACK },
        on: drawn?.on ?? props.layers.points.value.includes(id),
        county: false,
        category: null,
        rollupView: drawn && drawn.rollups.length > 0 ? drawn.view : null,
      }
    }
    const county = props.layers.internalDefinitions.value.find(l => l.id === id)
    if (county) {
      return {
        id,
        known: true,
        layer: toRowLayer(county),
        on: props.layers.internal.value.includes(id),
        county: true,
        category: null,
        // DW-1: the one definition shape that can actually carry these —
        // see `LayerDefinition.parent`/`.origin`.
        parent: county.parent,
        origin: county.origin,
      }
    }
    // A set may name a PUBLIC layer — `indexableLayersOf` offers them as index
    // terms, so a set can hold one and a formula can weigh one. They are not
    // in the internal manifest and were reading as lost, which is a county
    // choropleth the national map draws every day being called missing.
    const def = LAYER_REGISTRY[id]
    if (def) {
      const category = CATEGORY_OF.get(id)
      return {
        id,
        known: true,
        layer: toRowLayer(def),
        // The contamination choropleth is one boolean rather than a list, so
        // it is still toggleable — just not through a category array.
        on: category
          ? props.layers[category].value.includes(id)
          : id === 'contamination'
            ? props.layers.contaminationChoropleth.value
            : false,
        county: false,
        category: category ?? null,
        fixed: !category && id !== 'contamination',
      }
    }
    // A set may name something the library has since lost. P6-23: a count may
    // not disagree with the list it opens, so say so rather than drop a row.
    return lostRow(id)
  }),
)

/** The same toggles the public map calls — a county layer scores, a feature
 *  layer draws, and the two go down different paths in the state. */
function toggle(row: Row): void {
  if (row.category) props.layers.toggle[row.category](row.id)
  else if (row.id === 'contamination') props.layers.toggle.contaminationChoropleth()
  else if (row.county) props.layers.toggle.internal(row.id)
  // RU-3: one checkbox, whichever view the row is in. With no roll-ups this
  // is `toggle.points` exactly as it always was.
  else props.layers.toggle.drawnRow(row.id)
}

/** RU-3: the switch on a drawn layer's row. */
function setView(layerId: string, view: 'points' | 'county'): void {
  props.layers.toggle.drawnRowView(layerId, view)
}

/** DW-1: one dataset row, plus the measures nested beneath it — grouped
 *  mode only. `rows` itself is untouched; this just says where each one
 *  belongs. */
interface DatasetGroup {
  row: Row
  measures: Row[]
}

const datasetGroups = computed<DatasetGroup[]>(() => {
  const measuresOf = new Map<string, Row[]>()
  for (const row of rows.value) {
    if (!row.parent) continue
    const siblings = measuresOf.get(row.parent) ?? []
    siblings.push(row)
    measuresOf.set(row.parent, siblings)
  }
  return rows.value
    .filter(row => !row.parent && row.origin !== 'working-set')
    .map(row => ({ row, measures: measuresOf.get(row.id) ?? [] }))
})

/**
 * DP-A3: is anything on this list still waiting on the manifest?
 *
 * Said ONCE, at the top, rather than once per row: seven rows each reading
 * "Loading layers…" is the same noise the seven "not in the library any more"
 * rows were, in a friendlier voice. The rows themselves get a skeleton bar,
 * which holds the list's height so nothing jumps when the names land.
 *
 * A row this list can already place — a public registry layer needs no
 * manifest — renders as itself throughout, so the panel is never wholly
 * blank while one id is pending.
 */
const pending = computed(() => props.loading && rows.value.some(row => !row.known))

/** DW-1: working-set composites, under their own heading after the
 *  datasets — they answer to the set, not to a dataset row, so they never
 *  nest under one. */
const workingSetRows = computed<Row[]>(() => rows.value.filter(row => row.origin === 'working-set'))

/**
 * DW-1: which dataset rows start open.
 *
 * Collapsed by default, except a dataset whose currently-on measure would
 * otherwise vanish from view the instant the panel first renders. Computed
 * once, into a plain ref rather than kept in sync with `rows` — a later
 * toggle elsewhere on the map must not reopen or reclose a group the reader
 * already decided about.
 */
const openGroups = ref<Set<string>>(
  new Set(rows.value.filter(row => row.parent && row.on).map(row => row.parent as string)),
)

function isGroupOpen(id: string): boolean {
  return openGroups.value.has(id)
}

function toggleGroup(id: string): void {
  if (openGroups.value.has(id)) openGroups.value.delete(id)
  else openGroups.value.add(id)
}

/** How many rows are out of sight past the bottom of the list. */
const list = ref<HTMLElement | null>(null)
const below = ref(0)

function countBelow(): void {
  const box = list.value
  if (!box) return
  const edge = box.getBoundingClientRect().bottom
  below.value = [...box.children].filter(row => row.getBoundingClientRect().top > edge - 16).length
}

function scrollOn(): void {
  const box = list.value
  box?.scrollBy({ top: box.clientHeight * 0.8, behavior: 'smooth' })
}

const listSizes = new ResizeObserver(countBelow)
onMounted(() => {
  if (!list.value) return
  listSizes.observe(list.value)
  // The rows arrive with the manifest, and a row grows when it is opened.
  new MutationObserver(countBelow).observe(list.value, { childList: true, subtree: true })
  countBelow()
})
onBeforeUnmount(() => listSizes.disconnect())

/** "1 measure", "9 measures" — the disclosure's own label. */
function measuresLabel(count: number): string {
  return `${count} measure${count === 1 ? '' : 's'}`
}
</script>

<style scoped>
/* P9-10: over the canvas, in the tier the public map's Lens wears. The list
   itself is unchanged — what moved is where it sits, because a control for
   the map belongs ON the map and not below the fold under it. */
.set-layers-panel {
  display: flex;
  flex-direction: column;
  padding: 8px 10px;
}

.set-layers-head {
  margin: 0 0 5px;
  font-size: var(--blo-text-eyebrow);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}

.set-layers {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.2rem;
  /* Over a short map a long list scrolls, and the scale under it stays put. */
  flex: 0 1 auto;
  min-height: 3rem;
  overflow-y: auto;
}
/* A row cut by the edge fades, so it reads as going on rather than as broken. */
.set-layers--more {
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
}
.set-layers-below {
  flex: none;
  align-self: flex-start;
  margin-top: 4px;
  padding: 0;
  font: inherit;
  font-size: var(--blo-text-caption);
  font-weight: 500;
  color: var(--blo-green-deep, #1f7a2e);
  background: none;
  border: 0;
  cursor: pointer;
}
.set-layers-below:hover {
  text-decoration: underline;
}
/* DW-1: the one rule this grouping gets — a measure reads as nested
   under its dataset by being indented under it, nothing else. */
.set-layer--measure {
  margin-left: 1.25rem;
}
.set-layer-missing {
  font-size: var(--blo-text-meta);
  color: #92400e;
  overflow-wrap: anywhere;
}
/* DP-A3: the loading state. A quiet note in the heading says what is
   happening once; each pending row holds its place with a bar, so the list
   does not grow under the reader's cursor as the names arrive. Neither says
   an id out loud — a reader has no use for `internal-broadband-county`. */
.set-layers-loading {
  margin-left: 6px;
  font-weight: 400;
  letter-spacing: normal;
  text-transform: none;
  color: var(--blo-stone, #6b6560);
}
.set-layer-skeleton {
  display: block;
  height: 0.95rem;
  border-radius: 3px;
  background: var(--blo-cream-divider, #e0d9ca);
  opacity: 0.7;
}
/* DW-5: the row's own look — label, swatch, name, year, geometry — moved
   into `LayerRow` with the markup, so the pane and the Lens cannot drift
   apart again. */
</style>

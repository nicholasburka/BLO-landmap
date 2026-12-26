<template>
  <!-- Phase 4d: mounted only inside the Lens "Layers" tab — the picker UI,
       with no chrome of its own.

       DP-C3 placement 1: the SECTIONS are gone. This file carried an
       "Internal" block of 220 flat toggles in manifest order and seven
       hand-coded public category blocks whose headings disagreed with the
       taxonomy ("Economic Indicators" for Jobs and income, "Racial Equity"
       for Equity) — about 85 screens in a 394px scroller with no search.
       `LayerBrowser` is the list now. What is left here is the two switches
       that are NOT layers, and the wiring that says which of this
       component's twelve toggles each row goes down. -->
  <div class="layer-control-content layer-control-content--embedded" @click.stop>
    <p class="blo-type-meta layer-what" data-testid="layers-what">
      Each layer is one measure, such as homeownership or life expectancy. Turn on two or more to score counties on them
      together.
    </p>
    <!-- BLO Livability Index, first and outside the browser. No weight or
         direction, as it has never had them: the precomputed index is what
         "no query" MEANS (`allSelectedLayers` excludes it), so a slider here
         would offer to weight a layer that takes no part in the score. It is
         not in the topic groups either, for the same reason — it is the
         map's own default, not one subject among fourteen. -->
    <LayerRow
      v-for="layer in indexLayers"
      :key="layer.id"
      density="full"
      :layer="publicRow(layer)"
      :checked="selectedDemographicLayers.includes(layer.id)"
      @toggle="$emit('toggle-demographic', $event)"
    />

    <!-- The master switch over the five EPA site layers — one control for a
         SET of them, so it is the one row here that is not a layer at all and
         cannot be a row in a topic group. The five layers themselves are
         rows, under Environment, where their subject puts them. -->
    <LayerRow
      v-if="!devModeOnly"
      density="full"
      :layer="ALL_SITES_ROW"
      :can-add="false"
      :checked="showContaminationLayers"
      @toggle="$emit('toggle-contamination-layers')"
    />

    <LayerBrowser
      surface="map"
      density="full"
      :layers="browserLayers"
      :selected="selectedIds"
      :scoring="scoringOf"
      :rollup-rows="rollupRows"
      :row-note="noteOf"
      data-testid="map-layer-browser"
      @toggle="onToggle"
      @retry="(id: string) => $emit('retry-contamination', id)"
      @set-view="(id: string, view: 'points' | 'county') => $emit('set-point-view', id, view)"
      @update-weight="(id: string, w: number) => $emit('update-weight', id, w)"
      @update-direction="(id: string, d: string) => $emit('update-direction', id, d)"
      @update-filter="(id: string, f: ScoringFilter | null) => $emit('update-filter', id, f)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import type {
  DemographicLayer,
  EconomicLayer,
  HousingLayer,
  EquityLayer,
  TransportationLayer,
  ContaminationLayer,
} from '@/config/layerConfig'
import type { ScoringFilter } from '@/types/mapTypes'
import type { LayerDefinition } from '@/config/layerRegistry'
import type { InternalFeatureLayer } from '@/lib/internalLayers'
import type { DrawnRowState } from '@/composables/useMapState'
import {
  toFeatureRowLayer,
  toRegistryRowLayer,
  toRowLayer,
  toSiteRowLayer,
  type RowLayer,
} from '@/lib/layerRow'
import {
  topicForDefinition,
  type BrowserLayer,
  type RowNote,
  type RowScoring,
} from '@/lib/layerBrowser'
import LayerRow from '@/components/LayerRow.vue'
import LayerBrowser from '@/components/LayerBrowser.vue'

interface Props {
  demographicLayers: DemographicLayer[]
  economicLayers?: EconomicLayer[]
  housingLayers?: HousingLayer[]
  equityLayers?: EquityLayer[]
  transportationLayers?: TransportationLayer[]
  contaminationLayers?: ContaminationLayer[]
  /** P5-18: runtime-registered internal layers (logged-in only). */
  internalLayers?: LayerDefinition[]
  /** P5-24: internal point layers (logged-in only). */
  internalPointLayers?: InternalFeatureLayer[]
  selectedDemographicLayers: string[]
  selectedEconomicLayers?: string[]
  selectedHousingLayers?: string[]
  selectedEquityLayers?: string[]
  selectedTransportationLayers?: string[]
  selectedInternalLayers?: string[]
  selectedInternalFeatureLayers?: string[]
  showContaminationLayers: boolean
  showContaminationChoropleth: boolean
  devModeOnly?: boolean
  /** When true, show weight sliders and direction toggles for selected layers */
  showScoringControls?: boolean
  layerWeights?: Record<string, number>
  layerDirections?: Record<string, string>
  /** Active threshold filters, indexed by layer id (one per layer max) */
  activeFilters?: ScoringFilter[]
  /**
   * RU-3: each drawn layer's row — its view, its one checkbox and whether it
   * has roll-ups at all — by layer id.
   *
   * A plain record and not the map state, because this component ships in the
   * PUBLIC map's bundle and takes everything it draws as props (P5-5's
   * bundle-leak rule, and the reason it has twenty of them). Absent is the
   * public map before login and every spec that mounts this with overlays and
   * no roll-ups: the row then reads `selectedInternalFeatureLayers` and gets
   * no switch, exactly as it did before RU-3.
   */
  rollupRows?: Record<string, DrawnRowState>
}

const props = defineProps<Props>()

const emit = defineEmits<{
  'toggle-demographic': [layerId: string]
  'toggle-economic': [layerId: string]
  'toggle-housing': [layerId: string]
  'toggle-equity': [layerId: string]
  'toggle-transportation': [layerId: string]
  'toggle-internal': [layerId: string]
  'toggle-internal-point': [layerId: string]
  'toggle-contamination': [layerId: string]
  /** P5-74: "try again" after a contamination GeoJSON failed to load. */
  'retry-contamination': [layerId: string]
  'toggle-contamination-layers': []
  'toggle-contamination-choropleth': []
  'update-weight': [layerId: string, weight: number]
  'update-direction': [layerId: string, direction: string]
  /** null → clear the filter for this layer */
  'update-filter': [layerId: string, filter: ScoringFilter | null]
  /** RU-3: Points | By county on a drawn layer's row. */
  'set-point-view': [layerId: string, view: 'points' | 'county']
}>()

/**
 * Which of this component's toggles a row goes down.
 *
 * The browser knows nothing about any of them — it emits `toggle` with an id
 * and this routes it, which is why one component can be the public map's
 * layer switch and a pane's and a picker's. The channel travels ON the row
 * rather than being worked out from the id, because the two disagree: a
 * layer's registry CATEGORY says what it is about and its config ARRAY says
 * how it is toggled, and `life_expectancy` is filed `health` while living in
 * `DEMOGRAPHIC_LAYERS`. DP-C4's drift is exactly that disagreement, and the
 * fix is to let each half answer its own question.
 */
type Channel =
  | 'demographic'
  | 'economic'
  | 'housing'
  | 'equity'
  | 'transportation'
  | 'internal'
  | 'internal-point'
  | 'site'
  | 'contamination-choropleth'

/**
 * The five EPA site overlays' subject.
 *
 * Read from the taxonomy through the choropleth of the same data, which IS a
 * registry layer (`contamination`, filed `environment`) — so the dots and the
 * county counts they roll up into file under one heading, and nothing here
 * writes a topic id down by hand.
 */
const SITE_TOPIC = topicForDefinition(LAYER_REGISTRY.contamination ?? { category: 'environment' })

/**
 * A public config row as a `RowLayer` (DW-5).
 *
 * The config carries an id, a name and a colour; the description, the source
 * and the YEAR are in the registry under the same id, which is where the
 * tooltip these rows used to show came from too (`layerConfig.tip()`). The
 * config's own name wins: a list must not start printing a different label
 * for a layer than it printed yesterday.
 */
function publicRow(layer: { id: string; name: string }): RowLayer {
  return toRegistryRowLayer(layer.id, layer.name) ?? { id: layer.id, name: layer.name, kind: 'scored' }
}

/** A public config layer as a browser row: the row, plus its own registry
 *  category read through the taxonomy, and the channel it toggles down. */
function publicBrowserLayer(layer: { id: string; name: string }, channel: Channel): BrowserLayer {
  const def = LAYER_REGISTRY[layer.id]
  return {
    row: publicRow(layer),
    topic: def ? topicForDefinition(def) : null,
    isPublic: true,
    channel,
    unit: def?.unit,
  }
}

/**
 * The index, which is a switch rather than a row in a group.
 *
 * Identified by the REGISTRY's `composite` category rather than by a config
 * field: `DemographicLayer.category` carried the Lens's old heading words
 * ("Demographics", "Health") and nothing else read it, so it went with the
 * headings. The registry has said `composite` about this layer since it
 * existed.
 */
const indexLayers = computed(() =>
  props.demographicLayers.filter(l => LAYER_REGISTRY[l.id]?.category === 'composite'),
)

/**
 * Everything the browser lists, in the order the groups are built FROM — the
 * grouping is the taxonomy's, so this order only decides which row wins a tie
 * inside a group. The library's own layers first, as they always have been.
 */
const browserLayers = computed<BrowserLayer[]>(() => {
  const out: BrowserLayer[] = []

  for (const def of props.internalLayers ?? []) {
    out.push({
      row: toRowLayer(def),
      topic: topicForDefinition(def),
      parent: def.parent,
      origin: def.origin,
      channel: 'internal',
      unit: def.unit,
    })
  }
  // P5-24 points, P7-3 lines, P7-9 states: overlays, not scoring layers, so
  // no row built here ever carries a weight.
  for (const layer of props.internalPointLayers ?? []) {
    out.push({
      row: toFeatureRowLayer(layer),
      topic: layer.topic ?? null,
      channel: 'internal-point',
    })
  }

  const indexIds = new Set(indexLayers.value.map(l => l.id))
  for (const layer of props.demographicLayers) {
    if (indexIds.has(layer.id)) continue
    out.push(publicBrowserLayer(layer, 'demographic'))
  }
  for (const layer of props.economicLayers ?? []) out.push(publicBrowserLayer(layer, 'economic'))
  for (const layer of props.housingLayers ?? []) out.push(publicBrowserLayer(layer, 'housing'))
  for (const layer of props.equityLayers ?? []) out.push(publicBrowserLayer(layer, 'equity'))
  for (const layer of props.transportationLayers ?? []) {
    out.push(publicBrowserLayer(layer, 'transportation'))
  }

  if (!props.devModeOnly) {
    // P5-74: each site layer's GeoJSON is fetched the first time it is
    // switched on, so the row carries the load's state — `noteOf` below.
    for (const layer of props.contaminationLayers ?? []) {
      out.push({
        row: toSiteRowLayer(layer),
        topic: SITE_TOPIC,
        isPublic: true,
        channel: 'site',
      })
    }
    out.push({
      row: COUNTY_POLLUTION_ROW,
      topic: topicForDefinition(LAYER_REGISTRY.contamination ?? { category: 'environment' }),
      isPublic: true,
      channel: 'contamination-choropleth',
      unit: LAYER_REGISTRY.contamination?.unit,
    })
  }
  return out
})

/** Which channel each row goes down, by id — built from the same list the
 *  browser renders, so a row cannot be listed and unroutable. */
const channelOf = computed(() => {
  const out = new Map<string, Channel>()
  for (const layer of browserLayers.value) {
    if (layer.channel) out.set(layer.row.id, layer.channel as Channel)
  }
  return out
})

function onToggle(layerId: string): void {
  const channel = channelOf.value.get(layerId)
  if (!channel) return
  if (channel === 'contamination-choropleth') return emit('toggle-contamination-choropleth')
  // One emit per channel, spelled out: the event names are a public contract
  // (`LensLayers` forwards them to `Map.vue`) and a computed key would hide
  // that from a reader of either file.
  switch (channel) {
    case 'demographic':
      return emit('toggle-demographic', layerId)
    case 'economic':
      return emit('toggle-economic', layerId)
    case 'housing':
      return emit('toggle-housing', layerId)
    case 'equity':
      return emit('toggle-equity', layerId)
    case 'transportation':
      return emit('toggle-transportation', layerId)
    case 'internal':
      return emit('toggle-internal', layerId)
    case 'internal-point':
      return emit('toggle-internal-point', layerId)
    case 'site':
      return emit('toggle-contamination', layerId)
  }
}

/** RU-3: the row's one checkbox — on when the overlay OR one of its roll-ups
 *  is drawn. Falls back to the overlay selection when the host says nothing
 *  about roll-ups. */
const drawnChecked = (layerId: string): boolean =>
  props.rollupRows?.[layerId]?.on ?? props.selectedInternalFeatureLayers?.includes(layerId) ?? false

/** Everything that is ON, across all twelve of this component's notions of
 *  selection — the browser takes one list. */
const selectedIds = computed<string[]>(() => {
  const out = [
    ...props.selectedDemographicLayers,
    ...(props.selectedEconomicLayers ?? []),
    ...(props.selectedHousingLayers ?? []),
    ...(props.selectedEquityLayers ?? []),
    ...(props.selectedTransportationLayers ?? []),
    ...(props.selectedInternalLayers ?? []),
  ]
  for (const layer of props.internalPointLayers ?? []) {
    if (drawnChecked(layer.id)) out.push(layer.id)
  }
  for (const layer of props.contaminationLayers ?? []) {
    if (layer.visible) out.push(layer.id)
  }
  if (props.showContaminationChoropleth) out.push('contamination')
  return out
})

/** P5-74: the on-demand load's state, for the five site rows. */
const noteOf = (layerId: string): RowNote => {
  const layer = props.contaminationLayers?.find(l => l.id === layerId)
  if (!layer) return null
  return layer.status === 'loading' ? 'loading' : layer.status === 'error' ? 'error' : null
}

/** The master switch over the five EPA site layers — one control for a set of
 *  them, so it is the one row here that is not a layer at all. */
const ALL_SITES_ROW: RowLayer = {
  id: 'all-contamination-sites',
  name: 'All Individual Sites',
  description: 'Toggle all individual EPA contamination sites on or off.',
  kind: 'site',
}

/** The county choropleth of site counts, which IS a scored layer — its
 *  registry entry is `contamination`, and that is where its date comes
 *  from. */
const COUNTY_POLLUTION_ROW: RowLayer = {
  ...(toRegistryRowLayer('contamination', 'County-Level Polluted Site Comparison') ?? {
    id: 'contamination',
    name: 'County-Level Polluted Site Comparison',
    kind: 'scored',
  }),
}

/** A shaded state layer (Nick, 2026-12-08). Selected like a county layer, and
 *  deliberately not a term in the county score: it carries one number per
 *  state, so no county has a value for it. */
const isStateLayer = (layerId: string): boolean =>
  (props.internalLayers ?? []).some(l => l.id === layerId && l.geometry === 'state')

/**
 * Does this row show weight and direction — scoring on, this layer in the
 * score, and the five values the controls need.
 *
 * The question spans every selection array, which is why the row itself
 * cannot answer it — and a shaded state layer is the one selected layer that
 * is in none of them, so a slider there would offer to weight a layer the
 * score cannot see.
 */
const scoringOf = (layerId: string): RowScoring | null => {
  if (!props.showScoringControls) return null
  if (!selectedIds.value.includes(layerId)) return null
  if (isStateLayer(layerId)) return null
  // An overlay scores in nothing, and neither does a site layer.
  const channel = channelOf.value.get(layerId)
  if (channel === 'internal-point' || channel === 'site') return null
  const reg = LAYER_REGISTRY[layerId]
  return {
    weight: props.layerWeights?.[layerId] ?? 5,
    direction: props.layerDirections?.[layerId] ?? reg?.direction ?? 'neutral',
    filter: props.activeFilters?.find(f => f.layerId === layerId) ?? null,
    range: reg?.range ?? { min: 0, max: 100 },
    unit: reg?.unit ?? '',
  }
}
</script>

<style scoped>
/* The host (Lens "Layers" tab) owns the panel chrome — this just renders
   the picker UI flush inside whatever container it's mounted in. */
.layer-control-content {
  background: transparent;
  padding: 0;
}

.layer-what {
  margin: 0 0 8px;
}

/* DP-C3: the seven `.category-header` blocks and their accordion state are
   gone with the sections — `LayerBrowser` owns the headings, the counts and
   the disclosure now, and owns them once for all four surfaces.

   DW-5: the row's own chrome — swatch, name, year, geometry, Details, the
   weight slider — belongs to `LayerRow`. */
</style>

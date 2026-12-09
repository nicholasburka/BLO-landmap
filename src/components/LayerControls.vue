<template>
  <!-- Phase 4d: this component is mounted only inside the Lens "Layers"
       tab. The standalone pill-and-toggle chrome (top-right "Data Layers"
       button) was retired with the Lens; this is the picker UI only.

       DW-5: every row in here is a `LayerRow` at full density. The twelve
       hand-written row blocks this file carried had drifted — six were
       byte-identical, the internal ones alone carried About/Data links, the
       EPA ones alone carried a load state, and none carried the year. What is
       left is the SECTIONS, which is what this component is actually for. -->
  <div class="layer-control-content layer-control-content--embedded" @click.stop>
      <!-- BLO Livability Index (no category). No weight or direction, as it
           has never had them: the precomputed index is what "no query" MEANS
           (`allSelectedLayers` excludes it), so a slider here would offer to
           weight a layer that takes no part in the score. -->
      <LayerRow
        v-for="layer in indexLayers"
        :key="layer.id"
        density="full"
        :layer="publicRow(layer)"
        :checked="selectedDemographicLayers.includes(layer.id)"
        @toggle="$emit('toggle-demographic', $event)"
      />

      <!-- P5-18: internal library layers — the prop is only ever non-empty
           for a logged-in internal user, so the section never renders on
           the public map. -->
      <template v-if="(internalLayers && internalLayers.length > 0) || (internalPointLayers && internalPointLayers.length > 0)">
        <h3 class="category-header" data-testid="internal-layers-header" @click="toggleCategory('internal')">
          <span class="arrow" :class="{ expanded: expandedCategories.internal }">▶</span>
          Internal
        </h3>
        <div v-show="expandedCategories.internal" data-testid="internal-layers">
          <LayerRow
            v-for="layer in internalLayers"
            :key="layer.id"
            density="full"
            :layer="toRowLayer(layer)"
            :checked="selectedInternalLayers?.includes(layer.id) ?? false"
            :show-scoring="scoringFor(layer.id)"
            :weight="getWeight(layer.id)"
            :direction="getDirection(layer.id)"
            :filter="getFilter(layer.id)"
            :range="getRange(layer.id)"
            :unit="getUnit(layer.id)"
            @toggle="$emit('toggle-internal', $event)"
            @update-weight="(id, w) => $emit('update-weight', id, w)"
            @update-direction="(id, d) => $emit('update-direction', id, d)"
            @update-filter="(id, f) => $emit('update-filter', id, f)"
          />
          <!-- P5-24 points, P7-3 lines, P7-9 states: overlays, not scoring
               layers (no weight controls). The swatch is drawn as the shape
               the layer draws, so the legend reads as the map does. -->
          <LayerRow
            v-for="layer in internalPointLayers ?? []"
            :key="layer.id"
            density="full"
            data-testid="internal-point-layer"
            :layer="toFeatureRowLayer(layer)"
            :checked="drawnChecked(layer.id)"
            :rollup-view="rollupViewOf(layer.id)"
            @toggle="$emit('toggle-internal-point', $event)"
            @set-view="(id, view) => $emit('set-point-view', id, view)"
          />
        </div>
      </template>

      <!-- Demographics Category -->
      <template v-if="demographicCategoryLayers.length > 0">
        <h3 class="category-header" @click="toggleCategory('demographics')">
          <span class="arrow" :class="{ expanded: expandedCategories.demographics }">▶</span>
          Demographics
        </h3>
        <div v-show="expandedCategories.demographics">
          <LayerRow
            v-for="layer in demographicCategoryLayers"
            :key="layer.id"
            density="full"
            :layer="publicRow(layer)"
            :checked="selectedDemographicLayers.includes(layer.id)"
            :show-scoring="scoringFor(layer.id)"
            :weight="getWeight(layer.id)"
            :direction="getDirection(layer.id)"
            :filter="getFilter(layer.id)"
            :range="getRange(layer.id)"
            :unit="getUnit(layer.id)"
            @toggle="$emit('toggle-demographic', $event)"
            @update-weight="(id, w) => $emit('update-weight', id, w)"
            @update-direction="(id, d) => $emit('update-direction', id, d)"
            @update-filter="(id, f) => $emit('update-filter', id, f)"
          />
        </div>
      </template>

      <template v-if="economicLayers && economicLayers.length > 0">
        <h3 class="category-header" @click="toggleCategory('economic')">
          <span class="arrow" :class="{ expanded: expandedCategories.economic }">▶</span>
          Economic Indicators
        </h3>
        <div v-show="expandedCategories.economic">
          <LayerRow
            v-for="layer in economicLayers"
            :key="layer.id"
            density="full"
            :layer="publicRow(layer)"
            :checked="selectedEconomicLayers?.includes(layer.id) ?? false"
            :show-scoring="scoringFor(layer.id)"
            :weight="getWeight(layer.id)"
            :direction="getDirection(layer.id)"
            :filter="getFilter(layer.id)"
            :range="getRange(layer.id)"
            :unit="getUnit(layer.id)"
            @toggle="$emit('toggle-economic', $event)"
            @update-weight="(id, w) => $emit('update-weight', id, w)"
            @update-direction="(id, d) => $emit('update-direction', id, d)"
            @update-filter="(id, f) => $emit('update-filter', id, f)"
          />
        </div>
      </template>

      <template v-if="housingLayers && housingLayers.length > 0">
        <h3 class="category-header" @click="toggleCategory('housing')">
          <span class="arrow" :class="{ expanded: expandedCategories.housing }">▶</span>
          Housing & Affordability
        </h3>
        <div v-show="expandedCategories.housing">
          <LayerRow
            v-for="layer in housingLayers"
            :key="layer.id"
            density="full"
            :layer="publicRow(layer)"
            :checked="selectedHousingLayers?.includes(layer.id) ?? false"
            :show-scoring="scoringFor(layer.id)"
            :weight="getWeight(layer.id)"
            :direction="getDirection(layer.id)"
            :filter="getFilter(layer.id)"
            :range="getRange(layer.id)"
            :unit="getUnit(layer.id)"
            @toggle="$emit('toggle-housing', $event)"
            @update-weight="(id, w) => $emit('update-weight', id, w)"
            @update-direction="(id, d) => $emit('update-direction', id, d)"
            @update-filter="(id, f) => $emit('update-filter', id, f)"
          />
        </div>
      </template>

      <template v-if="equityLayers && equityLayers.length > 0">
        <h3 class="category-header" @click="toggleCategory('equity')">
          <span class="arrow" :class="{ expanded: expandedCategories.equity }">▶</span>
          Racial Equity
        </h3>
        <div v-show="expandedCategories.equity">
          <LayerRow
            v-for="layer in equityLayers"
            :key="layer.id"
            density="full"
            :layer="publicRow(layer)"
            :checked="selectedEquityLayers?.includes(layer.id) ?? false"
            :show-scoring="scoringFor(layer.id)"
            :weight="getWeight(layer.id)"
            :direction="getDirection(layer.id)"
            :filter="getFilter(layer.id)"
            :range="getRange(layer.id)"
            :unit="getUnit(layer.id)"
            @toggle="$emit('toggle-equity', $event)"
            @update-weight="(id, w) => $emit('update-weight', id, w)"
            @update-direction="(id, d) => $emit('update-direction', id, d)"
            @update-filter="(id, f) => $emit('update-filter', id, f)"
          />
        </div>
      </template>

      <template v-if="transportationLayers && transportationLayers.length > 0">
        <h3 class="category-header" @click="toggleCategory('transportation')">
          <span class="arrow" :class="{ expanded: expandedCategories.transportation }">▶</span>
          Transportation
        </h3>
        <div v-show="expandedCategories.transportation">
          <LayerRow
            v-for="layer in transportationLayers"
            :key="layer.id"
            density="full"
            :layer="publicRow(layer)"
            :checked="selectedTransportationLayers?.includes(layer.id) ?? false"
            :show-scoring="scoringFor(layer.id)"
            :weight="getWeight(layer.id)"
            :direction="getDirection(layer.id)"
            :filter="getFilter(layer.id)"
            :range="getRange(layer.id)"
            :unit="getUnit(layer.id)"
            @toggle="$emit('toggle-transportation', $event)"
            @update-weight="(id, w) => $emit('update-weight', id, w)"
            @update-direction="(id, d) => $emit('update-direction', id, d)"
            @update-filter="(id, f) => $emit('update-filter', id, f)"
          />
        </div>
      </template>

      <template v-if="!devModeOnly">
        <h3 class="category-header" @click="toggleCategory('epa')">
          <span class="arrow" :class="{ expanded: expandedCategories.epa }">▶</span>
          Environment
        </h3>
        <div v-show="expandedCategories.epa">
          <LayerRow
            density="full"
            :layer="ALL_SITES_ROW"
            :checked="showContaminationLayers"
            @toggle="$emit('toggle-contamination-layers')"
          />

          <!-- Individual contamination layer checkboxes. P5-74: each one's
               GeoJSON is fetched the first time it is switched on, so the row
               carries the load's state — "Loading…" while it is on the way,
               and a retry button (the checkbox goes back off) when it fails. -->
          <div v-if="contaminationLayers && contaminationLayers.length > 0" class="layer-sublist">
            <LayerRow
              v-for="layer in contaminationLayers"
              :key="layer.id"
              density="full"
              :layer="toSiteRowLayer(layer)"
              :checked="layer.visible"
              :disabled="layer.status === 'loading'"
              @toggle="$emit('toggle-contamination', $event)"
            >
              <span
                v-if="layer.status === 'loading'"
                class="layer-state"
                role="status"
                data-testid="contamination-loading"
              >Loading…</span>
              <button
                v-else-if="layer.status === 'error'"
                type="button"
                class="layer-state layer-state--error"
                data-testid="contamination-error"
                @click="$emit('retry-contamination', layer.id)"
              >Could not load — try again</button>
            </LayerRow>
          </div>

          <LayerRow
            density="full"
            :layer="COUNTY_POLLUTION_ROW"
            :checked="showContaminationChoropleth"
            @toggle="$emit('toggle-contamination-choropleth')"
          />
        </div>
      </template>

      <!-- Health Category -->
      <template v-if="healthCategoryLayers.length > 0">
        <h3 class="category-header" @click="toggleCategory('health')">
          <span class="arrow" :class="{ expanded: expandedCategories.health }">▶</span>
          Health
        </h3>
        <div v-show="expandedCategories.health">
          <LayerRow
            v-for="layer in healthCategoryLayers"
            :key="layer.id"
            density="full"
            :layer="publicRow(layer)"
            :checked="selectedDemographicLayers.includes(layer.id)"
            :show-scoring="scoringFor(layer.id)"
            :weight="getWeight(layer.id)"
            :direction="getDirection(layer.id)"
            :filter="getFilter(layer.id)"
            :range="getRange(layer.id)"
            :unit="getUnit(layer.id)"
            @toggle="$emit('toggle-demographic', $event)"
            @update-weight="(id, w) => $emit('update-weight', id, w)"
            @update-direction="(id, d) => $emit('update-direction', id, d)"
            @update-filter="(id, f) => $emit('update-filter', id, f)"
          />
        </div>
      </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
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
import LayerRow from '@/components/LayerRow.vue'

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

defineEmits<{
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

/** RU-3: the row's one checkbox — on when the overlay OR one of its roll-ups
 *  is drawn. Falls back to the overlay selection when the host says nothing
 *  about roll-ups. */
const drawnChecked = (layerId: string): boolean =>
  props.rollupRows?.[layerId]?.on ?? props.selectedInternalFeatureLayers?.includes(layerId) ?? false

/** RU-3: the switch, for a drawn layer that actually has a county view. */
const rollupViewOf = (layerId: string): 'points' | 'county' | null => {
  const row = props.rollupRows?.[layerId]
  return row && row.rollups.length > 0 ? row.view : null
}

/** The sections, as data rather than as three `filter()` calls in the
 *  template: the index first (no category), then the two named ones. */
const indexLayers = computed(() => props.demographicLayers.filter(l => !l.category))
const demographicCategoryLayers = computed(() =>
  props.demographicLayers.filter(l => l.category === 'Demographics'),
)
const healthCategoryLayers = computed(() => props.demographicLayers.filter(l => l.category === 'Health'))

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

/**
 * The master switch over the five EPA site layers — one control for a set of
 * them, so it is the one row here that is not a layer at all.
 */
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

/** Check if a layer is currently selected (across all category arrays) */
const isLayerSelected = (layerId: string): boolean => {
  return (
    props.selectedDemographicLayers.includes(layerId) ||
    (props.selectedEconomicLayers?.includes(layerId) ?? false) ||
    (props.selectedHousingLayers?.includes(layerId) ?? false) ||
    (props.selectedEquityLayers?.includes(layerId) ?? false) ||
    (props.selectedTransportationLayers?.includes(layerId) ?? false) ||
    (props.selectedInternalLayers?.includes(layerId) ?? false)
  )
}

/** A shaded state layer (Nick, 2026-12-08). Selected like a county layer, and
 *  deliberately not a term in the county score: it carries one number per
 *  state, so no county has a value for it. */
const isStateLayer = (layerId: string): boolean =>
  (props.internalLayers ?? []).some(l => l.id === layerId && l.geometry === 'state')

/** Does this row show weight and direction: scoring on, and this layer in
 *  the score. The question spans every selection array, which is why the row
 *  itself cannot answer it — and a shaded state layer is the one selected
 *  layer that is in none of them, so a slider here would offer to weight a
 *  layer the score cannot see. */
const scoringFor = (layerId: string): boolean =>
  !!props.showScoringControls && isLayerSelected(layerId) && !isStateLayer(layerId)

const getWeight = (layerId: string): number => {
  return props.layerWeights?.[layerId] ?? 5
}

/** Look up the active filter for a given layer, or null if none. */
const getFilter = (layerId: string): ScoringFilter | null => {
  return props.activeFilters?.find(f => f.layerId === layerId) ?? null
}

/** Per-layer range + unit sourced from the registry — used by the filter slider. */
const getRange = (layerId: string): { min: number; max: number } => {
  const reg = LAYER_REGISTRY[layerId]
  return reg?.range ?? { min: 0, max: 100 }
}

const getUnit = (layerId: string): string => LAYER_REGISTRY[layerId]?.unit ?? ''

const getDirection = (layerId: string): string => {
  return props.layerDirections?.[layerId] ?? LAYER_REGISTRY[layerId]?.direction ?? 'neutral'
}

// Category expansion state
const expandedCategories = ref({
  demographics: false,
  economic: false,
  housing: false,
  equity: false,
  transportation: false,
  internal: true,
  epa: false,
  health: false,
})

const toggleCategory = (category: keyof typeof expandedCategories.value) => {
  expandedCategories.value[category] = !expandedCategories.value[category]
}
</script>

<style scoped>
/* The host (Lens "Layers" tab) owns the panel chrome — this just renders
   the picker UI flush inside whatever container it's mounted in. */
.layer-control-content {
  background: transparent;
  padding: 0;
}

.category-header {
  color: black;
  margin-top: 15px;
  margin-bottom: 8px;
  cursor: pointer;
  user-select: none;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
  font-weight: 600;
  padding: 4px 0;
  transition: color 0.2s;
}

.category-header:hover {
  color: #4a90e2;
}

.category-header:first-child {
  margin-top: 5px;
}

.arrow {
  display: inline-block;
  transition: transform 0.2s ease;
  font-size: 12px;
  color: #666;
}

.arrow.expanded {
  transform: rotate(90deg);
}

/* Phase 4d: standalone pill/toggle CSS removed — picker is embed-only now */

/* The five site layers sit under their own master switch. */
.layer-sublist {
  margin-left: 20px;
}

/* P5-74: the on-demand load's state, inline on the row. Quiet while it
   loads; the error is a button because it is the way back in. */
.layer-state {
  font-size: 11px;
  color: #6b6560;
  font-style: italic;
}

button.layer-state {
  padding: 0;
  border: none;
  background: none;
  font-family: inherit;
}

.layer-state--error {
  color: #b91c1c;
  cursor: pointer;
  text-decoration: underline;
  font-style: normal;
}

/* DW-5: the row's own chrome — swatch, name, year, geometry, Details, the
   weight slider — belongs to `LayerRow`, including the `ⓘ` tooltip's CSS and
   the `onMounted` listener that used to position it over the whole document.
   The tooltip is a disclosure now, so it needs neither. */
</style>

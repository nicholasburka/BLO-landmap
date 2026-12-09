<template>
  <!-- Phase 4d L4: thin wrapper around the layer-picker UI for use inside
       the Lens "Layers" tab. Phase 4e cleanup: no more `embedded` /
       `expanded` props — LayerControls is embed-only now. -->
  <LayerControls
    :demographic-layers="demographicLayers"
    :economic-layers="economicLayers"
    :housing-layers="housingLayers"
    :equity-layers="equityLayers"
    :transportation-layers="transportationLayers"
    :contamination-layers="contaminationLayers"
    :internal-layers="internalLayers"
    :internal-point-layers="internalPointLayers"
    :selected-demographic-layers="selectedDemographicLayers"
    :selected-economic-layers="selectedEconomicLayers"
    :selected-housing-layers="selectedHousingLayers"
    :selected-equity-layers="selectedEquityLayers"
    :selected-transportation-layers="selectedTransportationLayers"
    :selected-internal-layers="selectedInternalLayers"
    :selected-internal-feature-layers="selectedInternalFeatureLayers"
    :show-contamination-layers="showContaminationLayers"
    :show-contamination-choropleth="showContaminationChoropleth"
    :dev-mode-only="devModeOnly"
    :show-scoring-controls="showScoringControls"
    :layer-weights="layerWeights"
    :layer-directions="layerDirections"
    :active-filters="activeFilters"
    :rollup-rows="rollupRows"
    @toggle-demographic="(id: string) => $emit('toggle-demographic', id)"
    @toggle-economic="(id: string) => $emit('toggle-economic', id)"
    @toggle-housing="(id: string) => $emit('toggle-housing', id)"
    @toggle-equity="(id: string) => $emit('toggle-equity', id)"
    @toggle-transportation="(id: string) => $emit('toggle-transportation', id)"
    @toggle-internal="(id: string) => $emit('toggle-internal', id)"
    @toggle-internal-point="(id: string) => $emit('toggle-internal-point', id)"
    @toggle-contamination="(id: string) => $emit('toggle-contamination', id)"
    @retry-contamination="(id: string) => $emit('retry-contamination', id)"
    @toggle-contamination-layers="$emit('toggle-contamination-layers')"
    @toggle-contamination-choropleth="$emit('toggle-contamination-choropleth')"
    @update-weight="(id: string, w: number) => $emit('update-weight', id, w)"
    @update-direction="(id: string, d: string) => $emit('update-direction', id, d)"
    @update-filter="(id: string, f: ScoringFilter | null) => $emit('update-filter', id, f)"
    @set-point-view="(id: string, view: 'points' | 'county') => $emit('set-point-view', id, view)"
  />
</template>

<script setup lang="ts">
import LayerControls from '@/components/LayerControls.vue'
import type { ScoringFilter } from '@/types/mapTypes'
import type { DrawnRowState } from '@/composables/useMapState'

defineProps<{
  demographicLayers: any[]
  economicLayers?: any[]
  housingLayers?: any[]
  equityLayers?: any[]
  transportationLayers?: any[]
  contaminationLayers?: any[]
  internalLayers?: any[]
  internalPointLayers?: any[]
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
  showScoringControls?: boolean
  layerWeights?: Record<string, number>
  layerDirections?: Record<string, string>
  activeFilters?: ScoringFilter[]
  /** RU-3: each drawn layer's row — see `LayerControls`'s own prop. */
  rollupRows?: Record<string, DrawnRowState>
}>()

defineEmits<{
  (e: 'toggle-demographic', id: string): void
  (e: 'toggle-economic', id: string): void
  (e: 'toggle-housing', id: string): void
  (e: 'toggle-equity', id: string): void
  (e: 'toggle-transportation', id: string): void
  (e: 'toggle-internal', id: string): void
  (e: 'toggle-internal-point', id: string): void
  (e: 'toggle-contamination', id: string): void
  /** P5-74: "try again" after a contamination GeoJSON failed to load. */
  (e: 'retry-contamination', id: string): void
  (e: 'toggle-contamination-layers'): void
  (e: 'toggle-contamination-choropleth'): void
  (e: 'update-weight', id: string, weight: number): void
  (e: 'update-direction', id: string, direction: string): void
  (e: 'update-filter', id: string, filter: ScoringFilter | null): void
  /** RU-3: Points | By county on a drawn layer's row. */
  (e: 'set-point-view', id: string, view: 'points' | 'county'): void
}>()
</script>

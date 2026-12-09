<template>
  <!-- RU-3: what the drill-through did, and the way out of it. Beside the
       legend because that is where a reader looks to find out what the map
       currently is — and a map showing one county's worth of a national layer
       with nothing saying so is the defect this chip exists to prevent. -->
  <ul v-if="chips.length" class="county-chips" data-testid="county-filter-chips">
    <li v-for="chip in chips" :key="chip.layerId" class="county-chip" data-testid="county-filter-chip">
      <span class="county-chip-label">{{ chip.label }}</span>
      <button
        type="button"
        class="blo-act county-chip-clear"
        data-testid="county-filter-clear"
        :aria-label="`Show all of ${chip.layerName} again`"
        @click="layers.clearPointCountyFilter(chip.layerId)"
      >clear</button>
    </li>
  </ul>
</template>

<script setup lang="ts">
/**
 * "Hospitals in Shelby County, TN · clear" (RU-3).
 *
 * The county tooltip's "show them" is a filter applied from a hover, which is
 * the kind of act a reader forgets they performed. So the narrowing is always
 * SAID, next to the legend, with its own way out — and because it is read off
 * `pointCountyFilters` rather than held here, the chip cannot survive the
 * filter or the filter the chip.
 *
 * One chip per narrowed layer: two point layers can each be showing one
 * county's worth, and a single chip would have to pick one to name.
 */
import { computed } from 'vue'
import type { MapLayerState } from '@/composables/useMapState'
import { countyFilterChipLabel } from '@/lib/rollupMeasures'

const props = defineProps<{
  /** The same `MapLayerState` the canvas draws from. */
  layers: MapLayerState
}>()

interface Chip {
  layerId: string
  layerName: string
  label: string
}

const chips = computed<Chip[]>(() =>
  Object.entries(props.layers.pointCountyFilters.value)
    .filter(([, geoId]) => !!geoId)
    .map(([layerId, geoId]) => {
      const layerName =
        props.layers.pointDefinitions.value.find(l => l.id === layerId)?.name ?? layerId
      return {
        layerId,
        layerName,
        label: countyFilterChipLabel(layerName, props.layers.countyLabel(geoId)),
      }
    }),
)
</script>

<style scoped>
.county-chips {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

/* A chip, not a panel: it is one sentence about a narrowing, and it has to sit
   beside a legend without competing with it. */
.county-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 1px 8px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  background: #fff;
  font-size: var(--blo-text-meta);
}

.county-chip-label {
  color: var(--blo-ink, #111);
  overflow-wrap: anywhere;
}

.county-chip-clear {
  flex: none;
}
</style>

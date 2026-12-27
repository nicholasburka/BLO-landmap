<template>
  <div class="lens-legend">
    <!-- Single-layer or default state: full gradient + low/high labels -->
    <div v-if="primaryLegend" class="lens-legend-bar">
      <div class="lens-legend-title">{{ primaryTitle }}</div>
      <!-- P7-10: WHEN this layer's data is from. A choropleth gave no
           indication of its vintage, and for a dashboard that argues from a
           map — "where is the potential?" — that is a correctness problem
           rather than a nicety. The legend is where a layer announces itself,
           so it is where the date goes. -->
      <div v-if="primaryWhen" class="lens-legend-when" data-testid="legend-when">{{ primaryWhen }}</div>
      <div class="lens-legend-gradient" :style="{ background: primaryLegend.gradient }"></div>
      <div class="lens-legend-bounds">
        <span>{{ primaryLegend.lowLabel }}</span>
        <span>{{ primaryLegend.highLabel }}</span>
      </div>
      <div v-if="primaryScale" class="lens-legend-scale" data-testid="legend-scale">{{ primaryScale }}</div>
      <div v-if="compact && lowerIsBetter" class="lens-legend-scale" data-testid="legend-lower-better">
        Lower is better for {{ lowerIsBetter }}
      </div>
    </div>

    <p v-if="noDataCount" class="lens-legend-no-data" data-testid="legend-no-data">
      <span class="lens-legend-no-data-swatch" :style="{ background: NO_DATA_SWATCH }" aria-hidden="true"></span>
      No data ({{ noDataCount.toLocaleString() }} {{ noDataCount === 1 ? 'area' : 'areas' }})
    </p>

    <!-- Multi-layer (composite) score: BLO custom-index gradient + breakdown -->
    <div v-if="!compact && scoringBreakdown.length > 0" class="lens-legend-breakdown">
      <div class="lens-legend-breakdown-label">What's in this score</div>
      <ul class="lens-legend-breakdown-list">
        <li
          v-for="row in scoringBreakdown"
          :key="row.id"
          class="lens-legend-breakdown-row"
        >
          <span class="lens-legend-breakdown-name">{{ row.name }}</span>
          <!-- P7-10's hardest case: two layers drawn together can be a decade
               apart and the reader could not tell. The breakdown already
               enumerates the contributing layers, so one date per row is what
               makes both legible — compact here, with the full sentence on
               hover, because "2019–2023" and "Oct 2026" side by side is the
               whole point. -->
          <span v-if="row.when" class="lens-legend-breakdown-when" :title="row.whenLong" data-testid="legend-breakdown-when">{{ row.when }}</span>
          <span class="lens-legend-breakdown-arrow" :class="row.directionClass">{{ row.arrow }}</span>
          <span class="lens-legend-breakdown-weight">w {{ row.weight }}</span>
        </li>
      </ul>
    </div>

    <!-- Filter-applied note -->
    <p v-if="hasActiveFilters" class="lens-legend-filter-note">
      <span class="lens-legend-filter-dot" aria-hidden="true"></span>
      Grey counties are excluded by your filter.
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import { NO_DATA_SWATCH } from '@/lib/noData'
import { coversLabel, dataDateLabel, layerDatesOf, publishedLabel } from '@/lib/dataDates'

interface LayerLegendInfo {
  id: string
  name: string
  gradient: string
  lowLabel: string
  highLabel: string
  /** P7-10: the one sentence saying when this layer's data is from. */
  when: string
}

const UNIT_WORDS: Record<string, string> = { '%': 'percent', '$': 'dollars', index: '', score: '', category: '' }

interface ScoringBreakdownRow {
  id: string
  name: string
  arrow: string
  directionClass: string
  weight: number
  /** P7-10: compact, for a row in a list ("2019–2023"). */
  when: string
  /** The same date in full words, on hover. */
  whenLong: string
}

const props = defineProps<{
  selectedDemographicLayers: string[]
  selectedEconomicLayers: string[]
  selectedHousingLayers: string[]
  selectedEquityLayers: string[]
  selectedTransportationLayers: string[]
  /** P5-18: runtime-registered internal layers (logged-in only; omitted on the public map). */
  selectedInternalLayers?: string[]
  showContaminationChoropleth: boolean
  layerDirections: Record<string, string>
  layerWeights: Record<string, number>
  hasActiveFilters: boolean
  /** How many drawn areas have no value in what is shaded. */
  noDataCount?: number
  /** Without the breakdown, for a panel that already lists the layers. */
  compact?: boolean
}>()

function getLegend(id: string): LayerLegendInfo | null {
  const reg = LAYER_REGISTRY[id]
  if (!reg) return null
  return {
    id: reg.id,
    name: reg.name,
    gradient: reg.gradient.css,
    lowLabel: reg.gradient.lowLabel,
    highLabel: reg.gradient.highLabel,
    when: whenOf(id),
  }
}

/**
 * P7-10: the one sentence a legend has room for.
 *
 * `covers` answers the reader's question — *when is this data from?* — and the
 * grammar decides the words: a period reads "Covers 2019–2023", a snapshot
 * reads "As of October 2026", which is Nick's own split between a research
 * dataset and a living inventory. A layer that states only a release date
 * falls back to it, because for a list nobody has refreshed since 2019 that is
 * exactly the fact worth showing. '' for a layer that says nothing, which
 * renders no line at all — an untagged layer is not a defect.
 *
 * All three dates are on the layer's About page, where there is room for the
 * distinction to be spelled out.
 */
function whenOf(id: string): string {
  const reg = LAYER_REGISTRY[id]
  if (!reg) return ''
  const dates = layerDatesOf(reg)
  return coversLabel(dates.covers) || publishedLabel(dates.published)
}

/** The same fact, short enough for a breakdown row. */
function shortWhenOf(id: string): string {
  const reg = LAYER_REGISTRY[id]
  if (!reg) return ''
  const dates = layerDatesOf(reg)
  return dataDateLabel(dates.covers) || dataDateLabel(dates.published)
}

/** All non-BLO scoring layer IDs currently active. */
const scoringIds = computed<string[]>(() => {
  const all = [
    ...props.selectedDemographicLayers,
    ...props.selectedEconomicLayers,
    ...props.selectedHousingLayers,
    ...props.selectedEquityLayers,
    ...props.selectedTransportationLayers,
    ...(props.selectedInternalLayers ?? []),
  ].filter(id => id !== 'combined_scores' && id !== 'combined_scores_v2')
  if (props.showContaminationChoropleth) all.push('contamination')
  return all
})

/** The single layer whose gradient drives the choropleth right now.
 *  When ≥2 scoring layers are active, the choropleth shows a composite
 *  score using the BLO scale, so we render that gradient with a
 *  "Your score" title. */
const primaryLegend = computed<LayerLegendInfo | null>(() => {
  const ids = scoringIds.value
  if (ids.length >= 2) {
    return getLegend('combined_scores_v2')
  }
  if (ids.length === 1) return getLegend(ids[0])
  // No scoring → default BLO precomputed
  return getLegend('combined_scores_v2')
})

const primaryTitle = computed(() => {
  if (scoringIds.value.length >= 2) return 'Your score'
  return primaryLegend.value?.name ?? ''
})

/**
 * P7-10: the date under the title.
 *
 * Nothing when two or more layers are drawn, because then the title is
 * "Your score" and the dates belong to the contributing layers one by one —
 * a single date over a composite of a 2014 layer and a 2024 one would be a
 * claim about neither. The breakdown rows carry them instead, which is the
 * case the ticket exists for.
 */
const primaryWhen = computed(() => {
  if (scoringIds.value.length >= 2) return ''
  return primaryLegend.value?.when ?? ''
})

/** What the ramp is measured in, and which end is the good one where the
 *  colours would otherwise be read the wrong way round. */
const primaryScale = computed(() => {
  if (scoringIds.value.length >= 2) return 'Score out of 100 · higher is better'
  const reg = LAYER_REGISTRY[scoringIds.value[0] ?? 'combined_scores_v2']
  if (!reg) return ''
  // Some end labels already carry it ("Lower %"), and an index has none.
  const word = UNIT_WORDS[reg.unit] ?? reg.unit
  const unit = reg.gradient.lowLabel.includes('%') ? '' : word
  return [unit, reg.direction === 'lower_better' ? 'lower is better' : ''].filter(Boolean).join(' · ')
})

/** Breakdown rendered only in composite (≥2 layer) mode. */
const scoringBreakdown = computed<ScoringBreakdownRow[]>(() => {
  const ids = scoringIds.value
  if (ids.length < 2) return []
  return ids.map(id => {
    const reg = LAYER_REGISTRY[id]
    const dir = props.layerDirections[id] ?? reg?.direction ?? 'higher_better'
    return {
      id,
      name: reg?.name ?? id,
      arrow: dir === 'lower_better' ? '↓' : '↑',
      directionClass: dir === 'lower_better' ? 'dir-lower' : 'dir-higher',
      weight: props.layerWeights[id] ?? 5,
      when: shortWhenOf(id),
      whenLong: whenOf(id),
    }
  })
})

/** Compact, a score still says which of its layers count the other way. */
const lowerIsBetter = computed(() =>
  scoringBreakdown.value.filter(row => row.directionClass === 'dir-lower').map(row => row.name).join(', '),
)
</script>

<style scoped>
.lens-legend {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* Title above the gradient — Fraunces in subdued ink */
.lens-legend-title {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 14px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  margin-bottom: 6px;
  line-height: 1.2;
}

/* The gradient bar — full Lens width minus padding, the hero of this tab */
.lens-legend-gradient {
  height: 14px;
  width: 100%;
  border-radius: 4px;
  border: 1px solid rgba(17, 17, 17, 0.06);
}

.lens-legend-bounds {
  display: flex;
  justify-content: space-between;
  margin-top: 5px;
  font-size: var(--blo-text-micro);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
  font-feature-settings: "tnum";
}

.lens-legend-scale {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
}

.lens-legend-no-data {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
}

.lens-legend-no-data-swatch {
  flex: 0 0 auto;
  width: 16px;
  height: 12px;
  border: 1px solid rgba(17, 17, 17, 0.12);
  border-radius: 3px;
}

/* Breakdown — what's in the composite score */
.lens-legend-breakdown {
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
  padding-top: 10px;
}

.lens-legend-breakdown-label {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: var(--blo-text-micro);
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
  margin-bottom: 6px;
}

.lens-legend-breakdown-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* P7-10: when the data is from, under the layer's name and above its scale —
   subdued, because it qualifies the title rather than competing with it. */
.lens-legend-when {
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
  margin: -2px 0 6px;
  font-feature-settings: "tnum";
}

.lens-legend-breakdown-row {
  display: grid;
  grid-template-columns: 1fr auto auto auto;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  color: var(--blo-ink-soft, #2a2a2a);
}

.lens-legend-breakdown-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.lens-legend-breakdown-arrow {
  font-weight: 700;
  font-size: 13px;
}
.lens-legend-breakdown-arrow.dir-higher { color: var(--blo-green-deep, #1f7a2e); }
.lens-legend-breakdown-arrow.dir-lower  { color: var(--blo-stone, #6b6560); }

.lens-legend-breakdown-when {
  font-size: var(--blo-text-micro);
  color: var(--blo-stone, #6b6560);
  white-space: nowrap;
  font-feature-settings: "tnum";
}

.lens-legend-breakdown-weight {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--blo-text-micro);
  color: var(--blo-stone, #6b6560);
  font-feature-settings: "tnum";
}

/* Filter note */
.lens-legend-filter-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding-top: 8px;
  border-top: 1px dashed var(--blo-cream-divider, #e0d9ca);
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
}

.lens-legend-filter-dot {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  background: rgba(200, 200, 200, 0.6);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
}
</style>

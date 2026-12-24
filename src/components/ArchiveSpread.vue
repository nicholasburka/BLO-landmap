<script setup lang="ts">
/**
 * DP-C6: the archive's spread, fronting the datasets browser.
 *
 * One compact table: a row per topic (taxonomy order), a column per
 * geometry a held layer can draw as, and an inline data-years bar per row. It
 * answers "what do we actually have, and in what shape" before a reader has
 * typed anything — and once they have (a search, any chip), it steps back to
 * one line, because the grid is an orientation device, not something to read
 * past on every visit.
 *
 * `DatasetsView` owns the data (`rows`, built off the same `DatasetRow[]`
 * the rest of the page filters) and the facets a click applies — this
 * component only draws the arithmetic `lib/archiveSpread.ts` already did and
 * emits what was pressed, so a cell's count and the list it opens can never
 * disagree (DP-C7).
 *
 * RF-2: it also says what it is — a caption, "Dataset types:" ahead of the
 * type columns, an icon and a one-line meaning on each, and a legend for the
 * bar, whose segments are pressable like the counts.
 */
import { computed, ref, watch } from 'vue'
import { NONE_VALUE } from '@/lib/browse'
import {
  buildArchiveSpread,
  spreadVintageBuckets,
  SPREAD_CAPTION,
  SPREAD_COLLAPSED_LABEL,
  SPREAD_GEOMETRIES,
  SPREAD_TYPES_LABEL,
  SPREAD_YEARS_LABEL,
  SPREAD_YEARS_MEANING,
  type SpreadGeometry,
  type SpreadRow,
  type SpreadTopicRow,
  type SpreadVintageBar,
} from '@/lib/archiveSpread'

const props = defineProps<{
  rows: SpreadRow[]
  /** The current year — read once by the caller, so a test is not tied to
   *  the day it runs (the Covers facet's own rule). */
  now: number
  /** Shown as one line instead of the grid while a search or a filter is
   *  active — the finder's own job, not this component's; it just reads the
   *  verdict. */
  collapsed: boolean
}>()

const emit = defineEmits<{
  'select-cell': [topicId: string, geometry: SpreadGeometry]
  'select-topic': [topicId: string]
  /** RF-2: `coversId` is the Covers facet's own value for the segment. */
  'select-vintage': [topicId: string, coversId: string]
}>()

const spread = computed<SpreadTopicRow[]>(() => buildArchiveSpread(props.rows, props.now))

/** A press on the collapsed line peeks at the grid without clearing
 *  whatever narrowed the list — pressing again puts it away. Resets the
 *  moment a fresh narrowing collapses the grid again, so re-entering this
 *  state always starts collapsed. */
const peeking = ref(false)
watch(
  () => props.collapsed,
  (now, before) => {
    if (now && !before) peeking.value = false
  },
)

const showGrid = computed(() => !props.collapsed || peeking.value)

function cellLabel(topic: SpreadTopicRow, geometry: { id: SpreadGeometry; label: string }): string {
  const count = topic.cells[geometry.id]
  return `Show ${topic.label}, ${geometry.label}: ${count} ${count === 1 ? 'dataset' : 'datasets'}`
}

function vintageTitle(topic: SpreadTopicRow): string {
  return topic.vintage
    .filter(bar => bar.count > 0)
    .map(bar => `${bar.label}: ${bar.count}`)
    .join(' · ')
}

/** Only the periods with something in them: a zero-width segment is a button
 *  nobody can see or press. */
function drawnBars(topic: SpreadTopicRow): SpreadVintageBar[] {
  return topic.vintage.filter(bar => bar.count > 0)
}

function segmentLabel(topic: SpreadTopicRow, bar: SpreadVintageBar): string {
  const when = bar.id === NONE_VALUE ? 'data years not stated' : `data years ${bar.label}`
  return `Show ${topic.label}, ${when}: ${bar.count} ${bar.count === 1 ? 'dataset' : 'datasets'}`
}

const buckets = computed(() => spreadVintageBuckets(props.now))

/** A period's colour, the same in the bar and its legend: one green, paler
 *  the older the data, and grey for "not stated". */
const segmentColors = computed<Record<string, string>>(() => {
  const dated = buckets.value.filter(bucket => bucket.id !== NONE_VALUE)
  const colors: Record<string, string> = { [NONE_VALUE]: '#c9c4bc' }
  dated.forEach((bucket, index) => {
    const strength = Math.round(30 + (70 * index) / Math.max(1, dated.length - 1))
    colors[bucket.id] = `color-mix(in srgb, var(--blo-green-deep, #1f7a2e) ${strength}%, #ffffff)`
  })
  return colors
})
</script>

<template>
  <section class="archive-spread" data-testid="archive-spread">
    <button
      v-if="collapsed"
      type="button"
      class="spread-toggle"
      :aria-expanded="showGrid"
      aria-controls="archive-spread-grid"
      data-testid="spread-toggle"
      @click="peeking = !peeking"
    >
      {{ SPREAD_COLLAPSED_LABEL }}
      <span class="spread-caret" aria-hidden="true">{{ showGrid ? '▴' : '▾' }}</span>
    </button>

    <div v-if="showGrid" id="archive-spread-grid">
      <p class="spread-caption" data-testid="spread-caption">{{ SPREAD_CAPTION }}</p>
      <div class="spread-scroll" data-testid="spread-grid">
        <div class="spread-grid" role="table" aria-label="Datasets by subject and dataset type, with the years their data covers">
          <span class="spread-cell spread-corner" data-testid="spread-types-label">{{ SPREAD_TYPES_LABEL }}</span>
          <span
            v-for="geometry in SPREAD_GEOMETRIES"
            :key="`head-${geometry.id}`"
            class="spread-cell spread-head"
            role="columnheader"
            :title="geometry.meaning"
            :aria-label="`${geometry.label}: ${geometry.meaning}`"
            :data-testid="`spread-head-${geometry.id}`"
          >
            <svg class="spread-icon" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" aria-hidden="true">
              <!-- A filled square in its outline: one county, coloured in. -->
              <template v-if="geometry.id === 'county'">
                <rect x="2" y="2" width="8" height="8" stroke-width="1" />
                <rect x="4" y="4" width="4" height="4" fill="currentColor" stroke="none" />
              </template>
              <circle v-else-if="geometry.id === 'point'" cx="6" cy="6" r="2.5" fill="currentColor" stroke="none" />
              <path v-else-if="geometry.id === 'line'" d="M2 9.5 10 2.5" stroke-width="1.75" stroke-linecap="round" />
              <rect v-else x="0.75" y="0.75" width="10.5" height="10.5" stroke-width="1.5" />
            </svg>
            {{ geometry.label }}
          </span>
          <span
            class="spread-cell spread-head"
            role="columnheader"
            :title="SPREAD_YEARS_MEANING"
            :aria-label="`${SPREAD_YEARS_LABEL}: ${SPREAD_YEARS_MEANING}`"
            data-testid="spread-head-years"
          >
            {{ SPREAD_YEARS_LABEL }}
          </span>

          <template v-for="topic in spread" :key="topic.topicId">
            <button
              type="button"
              class="spread-cell spread-topic"
              role="rowheader"
              :title="topic.label"
              :aria-label="`Show ${topic.label} datasets`"
              :data-testid="`spread-topic-${topic.topicId}`"
              @click="emit('select-topic', topic.topicId)"
            >
              {{ topic.label }}
            </button>
            <button
              v-for="geometry in SPREAD_GEOMETRIES"
              :key="`${topic.topicId}-${geometry.id}`"
              type="button"
              class="spread-cell spread-count"
              :class="{ 'spread-count--zero': topic.cells[geometry.id] === 0 }"
              :aria-label="cellLabel(topic, geometry)"
              :data-testid="`spread-cell-${topic.topicId}-${geometry.id}`"
              @click="emit('select-cell', topic.topicId, geometry.id)"
            >
              {{ topic.cells[geometry.id] }}
            </button>
            <span
              class="spread-cell spread-vintage"
              role="group"
              :title="vintageTitle(topic)"
              :aria-label="`Data years for ${topic.label}: ${vintageTitle(topic) || 'no datasets'}`"
              :data-testid="`spread-vintage-${topic.topicId}`"
            >
              <button
                v-for="bar in drawnBars(topic)"
                :key="bar.id"
                type="button"
                class="spread-vintage-seg"
                :style="{ flexGrow: bar.count, '--seg-color': segmentColors[bar.id] }"
                :aria-label="segmentLabel(topic, bar)"
                :data-testid="`spread-vintage-${topic.topicId}-${bar.id}`"
                @click="emit('select-vintage', topic.topicId, bar.id)"
              ></button>
            </span>
          </template>
        </div>
      </div>
      <p class="spread-legend" data-testid="spread-legend">
        <span>{{ SPREAD_YEARS_LABEL }}:</span>
        <span v-for="bucket in buckets" :key="bucket.id" class="spread-legend-item">
          <span class="spread-legend-swatch" :style="{ '--seg-color': segmentColors[bucket.id] }" aria-hidden="true"></span>
          {{ bucket.label }}
        </span>
      </p>
    </div>
  </section>
</template>

<style scoped>
.archive-spread {
  margin: 0 0 14px;
}

.spread-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 0;
  font: inherit;
  font-size: 13px;
  color: var(--blo-stone, #6b6560);
  background: none;
  border: none;
  cursor: pointer;
}

.spread-toggle:hover,
.spread-toggle:focus-visible {
  color: var(--blo-green-deep, #1f7a2e);
}

.spread-caption {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--blo-stone, #6b6560);
}

.spread-caret {
  font-size: 11px;
}

/* DP-C6: "under ~120 px tall on desktop" — fourteen topic rows are taller
   than that stacked flat, so the grid scrolls inside a fixed-height box
   rather than pushing the page down; the header row stays put while it
   does. */
.spread-scroll {
  max-height: 120px;
  overflow-y: auto;
  overflow-x: auto;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: var(--blo-radius-panel, 8px);
  background: #ffffff;
}

.spread-grid {
  display: grid;
  grid-template-columns: minmax(112px, 1fr) repeat(4, 68px) 120px;
  min-width: 504px;
}

.spread-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 3px 4px;
  font-size: 11px;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
  box-sizing: border-box;
}

.spread-head {
  position: sticky;
  top: 0;
  z-index: 2;
  gap: 4px;
  white-space: nowrap;
  font-weight: 600;
  color: var(--blo-stone, #6b6560);
  background: #ffffff;
}

.spread-corner {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 3;
  justify-content: flex-end;
  font-weight: 600;
  color: var(--blo-stone, #6b6560);
  white-space: nowrap;
  background: #ffffff;
}

.spread-icon {
  flex: none;
}

.spread-topic {
  position: sticky;
  left: 0;
  z-index: 1;
  justify-content: flex-start;
  overflow: hidden;
  font: inherit;
  font-size: 11px;
  color: var(--blo-ink, #111);
  text-align: left;
  white-space: nowrap;
  text-overflow: ellipsis;
  background: #ffffff;
  border: none;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
  cursor: pointer;
}

.spread-topic:hover,
.spread-topic:focus-visible {
  color: var(--blo-green-deep, #1f7a2e);
}

.spread-count {
  font: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--blo-ink, #111);
  background: none;
  border: none;
  cursor: pointer;
}

.spread-count--zero {
  color: var(--blo-stone-soft, #9a948e);
}

.spread-count:hover,
.spread-count:focus-visible {
  background: var(--blo-green-soft, #e7f3e9);
}

.spread-vintage {
  align-items: stretch;
  justify-content: flex-start;
  gap: 1px;
  padding: 0 6px;
}

/* The press target is the row's full height; the bar drawn in it is not. */
.spread-vintage-seg {
  flex-basis: 0;
  min-width: 8px;
  padding: 0;
  background: linear-gradient(var(--seg-color), var(--seg-color)) center / 100% 10px no-repeat;
  border: none;
  cursor: pointer;
}

.spread-vintage-seg:hover,
.spread-vintage-seg:focus-visible {
  background-size: 100% 16px;
}

.spread-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
}

.spread-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.spread-legend-swatch {
  width: 10px;
  height: 10px;
  background: var(--seg-color);
  border-radius: 1px;
}

@media (max-width: 640px) {
  .spread-grid {
    grid-template-columns: minmax(88px, 1fr) repeat(4, 58px) 88px;
    min-width: 408px;
  }

  .spread-cell,
  .spread-topic,
  .spread-count {
    font-size: 10px;
  }
}
</style>

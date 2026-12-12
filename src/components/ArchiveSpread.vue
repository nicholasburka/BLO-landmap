<script setup lang="ts">
/**
 * DP-C6: the archive's spread, fronting the datasets browser.
 *
 * One compact table: a row per topic (taxonomy order), a column per
 * geometry a held layer can draw as, and an inline vintage bar per row. It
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
 */
import { computed, ref, watch } from 'vue'
import {
  buildArchiveSpread,
  SPREAD_COLLAPSED_LABEL,
  SPREAD_GEOMETRIES,
  type SpreadGeometry,
  type SpreadRow,
  type SpreadTopicRow,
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

    <div v-if="showGrid" id="archive-spread-grid" class="spread-scroll" data-testid="spread-grid">
      <div class="spread-grid" role="table" aria-label="Held datasets by topic and geometry, with their vintage">
        <span class="spread-cell spread-corner" aria-hidden="true"></span>
        <span v-for="geometry in SPREAD_GEOMETRIES" :key="`head-${geometry.id}`" class="spread-cell spread-head" role="columnheader">
          {{ geometry.label }}
        </span>
        <span class="spread-cell spread-head" role="columnheader">Vintage</span>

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
            :title="vintageTitle(topic)"
            :aria-label="`Vintage for ${topic.label}: ${vintageTitle(topic) || 'nothing drawn'}`"
            :data-testid="`spread-vintage-${topic.topicId}`"
          >
            <span
              v-for="bar in topic.vintage"
              :key="bar.id"
              class="spread-vintage-seg"
              :class="{ 'spread-vintage-seg--none': bar.id === 'none' }"
              :style="{ flexGrow: bar.count || (topic.total ? 0.0001 : 1) }"
            ></span>
          </span>
        </template>
      </div>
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
  grid-template-columns: minmax(104px, 1fr) repeat(4, 34px) 56px;
  min-width: 420px;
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
  z-index: 1;
  font-weight: 600;
  color: var(--blo-stone, #6b6560);
  background: #ffffff;
}

.spread-corner {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 2;
  background: #ffffff;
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
  display: flex;
  align-items: stretch;
  gap: 1px;
  height: 10px;
  padding: 0 4px;
}

.spread-vintage-seg {
  flex-grow: 0.0001;
  flex-basis: 0;
  min-width: 1px;
  background: var(--blo-green-deep, #1f7a2e);
  border-radius: 1px;
}

.spread-vintage-seg--none {
  background: var(--blo-cream-deep, #e4dcc8);
}

@media (max-width: 640px) {
  .spread-grid {
    grid-template-columns: minmax(84px, 1fr) repeat(4, 28px) 40px;
    min-width: 360px;
  }

  .spread-cell,
  .spread-topic,
  .spread-count {
    font-size: 10px;
  }
}
</style>

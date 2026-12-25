<template>
  <aside class="drawer blo-panel blo-panel--primary" role="complementary" :aria-label="`${name} in this set`" data-testid="set-county-drawer">
    <header class="d-head">
      <div class="d-names">
        <h3 class="d-name" data-testid="set-county-drawer-name">{{ name }}</h3>
        <p class="blo-type-meta d-where" data-testid="set-county-drawer-where">
          {{ stateName ? stateName + ' · ' : '' }}{{ geoId }}
          <span class="d-position" data-testid="set-county-drawer-position">{{ positionLine }}</span>
        </p>
      </div>
      <button
        type="button"
        class="d-close"
        aria-label="Close this county"
        data-testid="set-county-drawer-close"
        @click="emit('close')"
      >✕</button>
    </header>

    <!-- Every column the table carries, in the table's own order, so the
         drawer and the row it came from cannot disagree. A blank stays `—`:
         this is a screen, and "nobody recorded a number" has to be
         distinguishable from a counted zero (RU-2). -->
    <dl class="d-cells">
      <template v-for="cell in cells" :key="cell.id">
        <dt class="d-cell-name">{{ cell.name }}</dt>
        <dd class="d-cell-value" :class="{ blank: cell.blank }" :data-testid="`set-county-cell-${cell.id}`">
          {{ cell.value }}
        </dd>
      </template>
    </dl>

    <p class="blo-actions d-acts">
      <!-- A Go, so it is a link: the place report is a page, and Back has to
           work from it. Scoped to this set, which is what makes the report
           read eleven sources instead of forty (P11-8). -->
      <LeaveForPlaceReport v-slot="{ ask }" :to="placeHref" :county="name">
        <RouterLink :to="placeHref" class="blo-act" data-testid="set-county-place" @click.capture="ask">Place report →</RouterLink>
      </LeaveForPlaceReport>
      <!-- A Show: free, reversible, nobody else sees it. It switches the tab
           and frames the county, which is a change to this screen. -->
      <button type="button" class="blo-act" data-testid="set-county-show-on-map" @click="emit('show-on-map')">
        Show on map
      </button>
      <!-- PP-A2: the Write, last. It names the set it writes to, which is the
           one the reader is working in and not always the one on this page. -->
      <PlaceToggle :geo-id="geoId" testid="set-county-place-toggle" />
    </p>

    <footer class="d-nav">
      <button
        type="button"
        class="blo-act"
        :disabled="!canPrev"
        data-testid="set-county-prev"
        @click="emit('prev')"
      >← Previous</button>
      <button
        type="button"
        class="blo-act"
        :disabled="!canNext"
        data-testid="set-county-next"
        @click="emit('next')"
      >Next →</button>
    </footer>
  </aside>
</template>

<script setup lang="ts">
/**
 * One county of a working set, opened from its row (DP-A4).
 *
 * **Why this is not `CountyRail`.** DW-6 asked for the public map's rail,
 * mounted in the set's pane, and the ticket allows this instead if the rail
 * cannot be mounted unedited. It cannot, for three reasons that are all about
 * the rail and none about this:
 *
 *  - the rail is `position: fixed; top: 80px; right: 16px; bottom: 16px` over
 *    the public map's whole viewport. The county table is a tab on a 1400px
 *    page, not a canvas, and a floating rail pinned to the window would cover
 *    the table it was opened from — the same complaint DP-A9 makes about it
 *    covering the zoom controls;
 *  - it has no "Show on map" and no Previous/Next outside `mode: 'walk'`,
 *    which brings a rank header and a walkthrough's aria labels with it, and
 *    adding either means editing the rail;
 *  - it is Track 3's file this week.
 *
 * So the rail stays where it is good — a county on a map — and this is the
 * same four facts beside a table: what the county is, what every column of
 * this set says about it, the two places to go next, and the way to the
 * neighbouring rows. Nothing is fetched: the row it is handed already carries
 * every value, because the table already had them (P11-5's rule).
 */
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import LeaveForPlaceReport from '@/components/LeaveForPlaceReport.vue'
import PlaceToggle from '@/components/PlaceToggle.vue'

const props = defineProps<{
  geoId: string
  /** "Shelby County, TN", or the GEOID when the lookup has no name for it. */
  name: string
  stateName: string
  /** Every column of the table, printed — `—` for a blank, `…` while a
   *  measure is still loading. The table prints these, not this. */
  cells: { id: string; name: string; value: string; blank: boolean }[]
  /** Where this row sits in the CURRENT sort, so Previous/Next mean
   *  something a reader can predict. */
  index: number
  total: number
  /** The sort, in the table's own words — "Flood risk, highest first". */
  sortLabel: string
  placeHref: string
}>()

const emit = defineEmits<{
  close: []
  prev: []
  next: []
  'show-on-map': []
}>()

const canPrev = computed(() => props.index > 0)
const canNext = computed(() => props.index < props.total - 1)

/** "Row 3 of 3,233 by Flood risk, highest first" — Previous and Next walk
 *  the sort that is on screen, so the line has to name it. */
const positionLine = computed(
  () => `· row ${(props.index + 1).toLocaleString()} of ${props.total.toLocaleString()} by ${props.sortLabel}`,
)
</script>

<style scoped>
/* In the flow, under the table it was opened from — not floating over it.
   A reader who opened a row is reading the row and the drawer together. */
.drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  min-width: 0;
}

.d-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.d-names {
  min-width: 0;
}

.d-name {
  margin: 0;
  font-family: var(--blo-font-display);
  font-size: 1.05rem;
  font-weight: 500;
  color: var(--blo-ink, #111);
  overflow-wrap: anywhere;
}

.d-where {
  margin: 2px 0 0;
}

.d-position {
  color: var(--blo-stone);
}

.d-close {
  flex-shrink: 0;
  padding: 0 4px;
  font-size: 15px;
  line-height: 1;
  color: var(--blo-stone);
  background: none;
  border: none;
  cursor: pointer;
}

.d-close:hover {
  color: var(--blo-ink, #111);
}

/* Two columns at a comfortable width, wrapping to one on a phone. A set can
   carry a dozen columns and a single stacked list of them is a scroll. */
.d-cells {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 14px;
  margin: 0;
  font-size: var(--blo-text-meta);
}

.d-cell-name {
  margin: 0;
  color: var(--blo-stone);
  overflow-wrap: anywhere;
}

.d-cell-value {
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--blo-ink, #111);
}

/* The blank reads as a blank, the same grey the table's own cell wears. */
.d-cell-value.blank {
  color: var(--blo-stone-soft);
}

.d-acts {
  margin: 2px 0 0;
}

.d-nav {
  display: flex;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--blo-cream-divider);
}
</style>

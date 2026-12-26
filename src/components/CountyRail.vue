<template>
  <aside
    v-if="visible"
    ref="railEl"
    class="county-rail blo-panel blo-panel--primary"
    data-testid="county-rail"
    :class="{
      'county-rail--walk': mode === 'walk',
      'county-rail--inspect': mode === 'inspect',
      'county-rail--collapsed': collapsed,
      'county-rail--inline': placement === 'inline',
    }"
    role="complementary"
    :aria-label="`County ${surface}`"
    tabindex="-1"
    @click.stop
  >
    <header class="rail-header">
      <!-- P15-2: no Back when the rail opened straight into the rank
           list with nothing inspected. There is no detail view behind
           it, so the arrow would strand the visitor on an empty card
           with a blank county name and no way back to the list. -->
      <button
        v-if="(view === 'rank' || view === 'listings') && !standaloneRank"
        type="button"
        class="rail-back"
        data-testid="county-rail-back"
        @click="view = 'detail'"
        aria-label="Back to county details"
        title="Back"
      >← Back</button>
      <span v-else-if="mode === 'walk'" class="rail-rank">
        {{ rank }}<span class="rail-rank-of"> of {{ total }}</span>
      </span>
      <span v-else class="rail-eyebrow">{{ standaloneRank ? 'Rankings' : 'County' }}</span>
      <!-- Collapsed-state context: when the user has minimized the rail
           on mobile, surface the county name in the header so the bar
           still reads as "this county is what's selected." Hidden on
           desktop and when expanded. -->
      <span v-if="collapsed && countyName" class="rail-header-county">{{ countyName }}</span>
      <div class="rail-header-actions">
        <button
          class="rail-collapse"
          type="button"
          @click="collapsed = !collapsed"
          :aria-label="`${collapsed ? 'Expand' : 'Collapse'} ${surface}`"
          :title="collapsed ? 'Expand' : 'Collapse'"
        >{{ collapsed ? '▲' : '▼' }}</button>
        <button
          class="rail-exit"
          type="button"
          @click="$emit('exit')"
          :aria-label="mode === 'walk' ? 'Exit walkthrough' : `Close ${surface}`"
          :title="mode === 'walk' ? 'Exit walkthrough (Esc)' : 'Close (Esc)'"
        >×</button>
      </div>
    </header>

    <div v-show="!collapsed" class="rail-body">

    <!-- =============== DETAIL VIEW (default) =============== -->
    <template v-if="view === 'detail'">
      <div class="rail-county">
        <h2 class="rail-county-name">{{ countyName }}</h2>
        <p v-if="stateName" class="rail-state">{{ stateName }}</p>
      </div>

      <div class="rail-exits">
        <!-- PP-A2: with the county's own actions and not among the numbers,
             whose "Add layer" is about a LAYER. Above them, because under
             them it fell off the screen when many layers were on. -->
        <PlaceToggle
          v-if="currentGeoId"
          class="rail-place-toggle"
          :geo-id="currentGeoId"
          :name="placeCounty"
          testid="rail-place-toggle"
        />
        <!-- DP-D3: everything about this county, not just what is drawn. The
             rail's own link, rather than a stop at the modal first: the modal
             is "the layers that are on, bigger", and the place report is the
             other question. -->
        <LeaveForPlaceReport v-if="placeHref" v-slot="{ ask }" :to="placeHref" :county="placeCounty" :nothing-to-lose="nothingToLose">
          <RouterLink
            class="rail-place"
            data-testid="county-rail-place"
            :to="placeHref"
            @click.capture="ask"
          >Place report →</RouterLink>
        </LeaveForPlaceReport>
        <button
          class="rail-details"
          type="button"
          @click="$emit('view-details')"
        >View full details ▸</button>
      </div>

      <div v-if="score != null" class="rail-score">
        <div class="rail-score-row">
          <span class="rail-score-label">{{ scoreLabel }}</span>
          <span class="rail-score-value">
            {{ score.toFixed(scoreScale === 5 ? 2 : 1) }}<span class="rail-score-unit"> / {{ scoreScale }}</span>
          </span>
        </div>
        <button
          v-if="scoreRank"
          type="button"
          class="rail-score-rank"
          data-testid="county-rail-score-rank"
          @click.stop="view = 'rank'"
          :aria-label="`Open full ranking — currently ${formatRank(scoreRank.rank)} of ${scoreRank.total}`"
          title="See where this county ranks among all counties"
        >
          rank {{ formatRank(scoreRank.rank) }} of {{ scoreRank.total.toLocaleString() }}
          <span class="rail-score-rank-arrow" aria-hidden="true">→</span>
        </button>
      </div>

      <ul v-if="stats.length > 0" class="rail-stats">
        <li
          v-for="stat in stats"
          :key="stat.layerId"
          class="rail-stat"
          :class="{
            'rail-stat--good': stat.delta === 'good',
            'rail-stat--bad': stat.delta === 'bad',
            'rail-stat--expanded': expandedStatId === stat.layerId,
          }"
          :title="stat.tooltip || stat.name"
        >
          <div class="rail-stat-row">
            <span class="rail-stat-label">
              {{ stat.name }}
              <!-- DP-A9.4: a real button, not an `aria-hidden` span with the
                   source hidden in a `title=`. The provenance of a rate like
                   "100% Black homeownership" is the whole of whether the
                   number means anything, and it was reachable by hover
                   alone — so a keyboard, a phone and a screen reader all got
                   nothing at all. -->
              <button
                v-if="stat.tooltip"
                type="button"
                class="rail-stat-info"
                :aria-expanded="expandedStatId === stat.layerId"
                :aria-label="`About ${stat.name}`"
                @click.stop="toggleStatTooltip(stat.layerId)"
              >ⓘ</button>
            </span>
            <span class="rail-stat-value">
              <span v-if="stat.delta === 'good' || stat.delta === 'bad'" class="rail-stat-pip" aria-hidden="true"></span>
              {{ stat.value }}
            </span>
            <!-- DP-B5: a stat IS a measure of a dataset, so the rail is one
                 of the places a reader meets a thing worth keeping. The
                 button reads "Add layer" because the county has a verb of its
                 own ("Mark this county"), and because the row already prints
                 which measure it is; the full sentence is its accessible
                 name, so a screen reader moving down the rail does not hear
                 "Add layer" eight times.

                 `requireSet`: nothing until a set is chosen — the rail is
                 eight rows deep over a map, and eight pickers is a column of
                 noise over the numbers somebody came to read. -->
            <AddToSetControl
              class="rail-stat-add"
              require-set
              density="compact"
              :layers="[stat.layerId]"
              :layer-names="[stat.name]"
              label="Add layer"
              in-label="In set ✓"
              :aria-label="`Add layer ${stat.name} to the set you are working in`"
              :testid="`rail-stat-add-${stat.layerId}`"
            />
          </div>
          <p
            v-if="stat.tooltip && expandedStatId === stat.layerId"
            class="rail-stat-tooltip"
          >
            {{ stat.tooltip }}
            <!-- DP-A9.4: and the way to the dataset itself. -->
            <RouterLink
              v-if="stat.sourceHref && internalUser"
              class="rail-stat-source"
              data-testid="rail-stat-source"
              :to="stat.sourceHref"
            >{{ stat.sourceLabel || 'About this data' }} →</RouterLink>
          </p>
        </li>
      </ul>

      <!-- Find land for sale: contextual CTA. Hidden until the parent
           wires `landSearch` (so a rail in a context without listings
           support — e.g. the walkthrough — won't show a dead button). -->
      <div v-if="landSearch" class="rail-land">
        <button
          type="button"
          class="rail-land-btn"
          :disabled="landSearch.loading || landSearch.disabled"
          @click="$emit('search-land')"
        >
          <span v-if="landSearch.loading" class="rail-land-spinner" aria-hidden="true"></span>
          <span v-else class="rail-land-icon" aria-hidden="true">⌂</span>
          <span>{{ landSearch.loading ? 'Searching listings…' : 'Find land for sale' }}</span>
        </button>
        <p v-if="landSearch.resultCount > 0" class="rail-land-result">
          <button type="button" class="rail-land-open" @click="view = 'listings'">
            view {{ landSearch.resultCount }} {{ landSearch.resultCount === 1 ? 'listing' : 'listings' }}
            <span class="rail-land-open-arrow" aria-hidden="true">→</span>
          </button>
          <button
            type="button"
            class="rail-land-clear"
            @click="$emit('clear-land')"
            title="Clears the filters, the conversation and the listings"
          >start over</button>
        </p>
        <p
          v-else-if="landSearch.failed && !landSearch.loading"
          class="rail-land-empty"
          data-testid="rail-land-failed"
        >
          Land listings are not available right now. Try again later.
        </p>
        <p v-else-if="landSearch.attempted && !landSearch.loading" class="rail-land-empty">
          No listings nearby — try another county.
        </p>
      </div>
    </template>

    <!-- =============== RANK VIEW (from "rank N of M" click) =============== -->
    <template v-else-if="view === 'rank'">
      <div class="rail-rank-titles">
        <span class="rail-rank-eyebrow">Ranked by</span>
        <h3 class="rail-rank-title">{{ scoreLabel }}</h3>
        <p class="rail-rank-sub">
          {{ rankCounties.length.toLocaleString() }} counties · click one to see it
        </p>
      </div>
      <ol class="rail-rank-list" ref="rankListEl" data-testid="county-rail-rank-list">
        <li
          v-for="row in rankCounties"
          :key="row.geoId"
          class="rail-rank-row"
          :class="{ 'rail-rank-row--current': row.geoId === currentGeoId }"
          :data-geoid="row.geoId"
          data-testid="county-rail-rank-row"
        >
          <button
            type="button"
            class="rail-rank-row-btn"
            @click="onPickRow(row.geoId)"
            :aria-current="row.geoId === currentGeoId ? 'true' : undefined"
          >
            <span class="rail-rank-num">{{ row.rank.toLocaleString() }}</span>
            <span class="rail-rank-name">
              <span class="rail-rank-county">{{ row.name }}</span>
              <span class="rail-rank-state">{{ row.stateAbbr }}</span>
            </span>
            <span class="rail-rank-score">
              {{ row.scoreFmt }}<span class="rail-rank-score-unit">/{{ scoreScale }}</span>
            </span>
          </button>
        </li>
      </ol>
    </template>

    <!-- =============== LISTINGS VIEW (from "view N listings" click) =============== -->
    <template v-else-if="view === 'listings' && landSearch">
      <div class="rail-listings-head">
        <span class="rail-listings-eyebrow">Land for sale near</span>
        <h3 class="rail-listings-title">{{ countyName }}</h3>
        <p class="rail-listings-sub">
          {{ landSearch.results.length }} {{ landSearch.results.length === 1 ? 'listing' : 'listings' }}
          <button
            v-if="landSearch.results.length > 0"
            type="button"
            class="rail-listings-csv"
            @click="$emit('download-listings')"
            title="Download all listings as CSV"
          >· download CSV</button>
        </p>
        <p class="rail-listings-note">
          Realtor links go to listing-agent websites, not the property page.
          You may need to search the address on Zillow, Realtor.com, or the
          MLS to find the property page.
        </p>
      </div>
      <ul class="rail-listings-list" ref="listingsListEl">
        <li
          v-for="listing in landSearch.results"
          :key="listing.id"
          class="rail-listing-card"
          :class="{ 'rail-listing-card--selected': listing.id === landSearch.selectedListingId }"
          :data-listing-id="listing.id"
          @mouseenter="$emit('hover-listing', listing.id)"
          @mouseleave="$emit('hover-listing', null)"
        >
          <button
            type="button"
            class="rail-listing-card-btn"
            @click="$emit('select-listing', listing.id)"
            :title="`Show ${listing.formattedAddress} on map`"
          >
            <div class="rail-listing-row">
              <span class="rail-listing-price">${{ listing.price.toLocaleString() }}</span>
              <span class="rail-listing-days" v-if="listing.daysOnMarket != null">{{ listing.daysOnMarket }}d on market</span>
            </div>
            <div class="rail-listing-address">{{ listing.formattedAddress }}</div>
            <div class="rail-listing-meta" v-if="listing.lotSize != null">
              {{ listing.lotSize.toLocaleString() }} sq ft lot
            </div>
          </button>
          <div class="rail-listing-links">
            <a
              v-if="listing.listingOffice && normalizeRealtorUrl(listing.listingOffice.website)"
              :href="normalizeRealtorUrl(listing.listingOffice.website)!"
              target="_blank"
              rel="noopener noreferrer"
              class="rail-listing-link"
              title="Opens the realtor's website in a new tab. You may still need to search the property page yourself."
              @click.stop
            >Realtor ↗</a>
            <a
              :href="`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(listing.formattedAddress)}`"
              target="_blank"
              rel="noopener noreferrer"
              class="rail-listing-link"
              @click.stop
            >Google Maps ↗</a>
          </div>
        </li>
      </ul>
    </template>

    <!-- =============== RANKINGS VIEW (Phase 4h — default for active query
         on mobile; replaces the standalone RankingPanel). Rows + state
         dropdown only. Walk-through, top-N, and filter pills are
         intentionally not migrated. =============== -->
    <template v-else-if="view === 'rankings'">
      <div class="rail-rankings-head">
        <span class="rail-rankings-eyebrow">Showing</span>
        <h3 v-if="queryDescriptor" class="rail-rankings-title">{{ queryDescriptor }}</h3>
        <h3 v-else class="rail-rankings-title">{{ scoreLabel }}</h3>
        <p class="rail-rankings-sub">
          {{ rankingsRows.length.toLocaleString() }}
          {{ rankingsRows.length === 1 ? 'county' : 'counties' }}
          · tap one to see it
        </p>
        <select
          class="rail-rankings-state"
          :value="selectedState"
          @change="selectedState = ($event.target as HTMLSelectElement).value"
          aria-label="Filter ranking by state"
        >
          <option value="">All states</option>
          <option v-for="abbr in availableStateOptions" :key="abbr" :value="abbr">{{ abbr }}</option>
        </select>
      </div>
      <ol class="rail-rank-list" data-testid="county-rail-rankings-list">
        <li
          v-for="row in rankingsRows"
          :key="row.geoId"
          class="rail-rank-row"
          :class="{ 'rail-rank-row--current': row.geoId === currentGeoId }"
        >
          <button
            type="button"
            class="rail-rank-row-btn"
            @click="onPickRow(row.geoId)"
            :aria-current="row.geoId === currentGeoId ? 'true' : undefined"
          >
            <span class="rail-rank-num">{{ row.rank.toLocaleString() }}</span>
            <span class="rail-rank-name">
              <span class="rail-rank-county">{{ row.name }}</span>
              <span class="rail-rank-state">{{ row.stateAbbr }}</span>
            </span>
            <!-- Rankings view always shows your score /100 — by
                 construction it only renders with an active query. -->
            <span class="rail-rank-score">
              {{ row.scoreFmt }}<span class="rail-rank-score-unit">/100</span>
            </span>
          </button>
        </li>
      </ol>
    </template>

    <footer v-if="view === 'detail' && mode === 'walk'" class="rail-nav">
      <button
        class="rail-nav-btn"
        type="button"
        @click="$emit('prev')"
        :disabled="rank != null && rank <= 1"
        aria-label="Previous county"
      >← Prev</button>
      <button
        class="rail-nav-btn rail-nav-btn--primary"
        type="button"
        @click="$emit('next')"
        :disabled="rank != null && total != null && rank >= total"
        aria-label="Next county"
      >Next →</button>
    </footer>
    </div>
  </aside>
</template>

<script setup lang="ts">
interface RankRow {
  geoId: string
  rank: number
  name: string
  stateAbbr: string
  scoreFmt: string
}

const props = defineProps<{
  visible: boolean
  /** "walk" — multi-county tour with prev/next/rank.
   *  "inspect" — single-county glance, X to close. */
  mode: 'walk' | 'inspect'
  /**
   * DP-D3 (DW-6): where this rail is mounted.
   *
   * `'fixed'` (the default) is the public map's: pinned to the viewport over
   * a full-screen map. `'inline'` is inside a `MapPane`'s own box — no
   * viewport offsets and no `z-index` of its own, so it rides the pane's
   * stacking context and scrolls with the page the pane is on.
   *
   * The set page could not mount this component unedited for exactly this
   * reason: a `position: fixed` panel over an in-flow table hangs in the
   * middle of the screen whatever the reader scrolls to, which is why
   * `SetCountyDrawer` exists. This prop is what retires that reason.
   */
  placement?: 'fixed' | 'inline'
  /**
   * DP-D3/DP-D4: the place report for the county on screen, when the host
   * has one to offer.
   *
   * A string rather than a GEOID because the two hosts carry different
   * things in it: the public map puts its own URL in `from=`, which after
   * DP-A6 holds the layers, weights and directions this rail's numbers were
   * read under, and that is how `/place`'s "Show on map" can reopen on the
   * score the reader came from rather than the default index.
   */
  placeHref?: string
  /** Leaving for the place report loses nothing here — see
   *  `LeaveForPlaceReport`. Absent, it asks. */
  nothingToLose?: boolean
  /** Walk-mode only — ignored in inspect mode. */
  rank?: number
  total?: number
  countyName: string
  stateName: string
  score: number | null
  /**
   * One row per measure. `tooltip` is the description and the provenance
   * line; `sourceHref`/`sourceLabel` (DP-A9.4) are the dataset's own page —
   * the library entry for a held dataset, the public layer page for a
   * registry one — so "where did this number come from" is a link a reader
   * can follow and a keyboard can reach, rather than a `title=` attribute on
   * an `aria-hidden` glyph.
   */
  stats: {
    layerId: string
    name: string
    value: string
    delta?: 'good' | 'bad' | 'neutral'
    tooltip?: string
    sourceHref?: string
    sourceLabel?: string
  }[]
  /** Scale denominator for the score: 5 for BLO Livability (default and
   *  single-layer), 100 for the multi-layer custom composite. */
  scoreScale?: 5 | 100
  /** Optional override for the score label. Defaults to context-appropriate
   *  copy: "BLO Livability Index" (default), "Your score" (custom). */
  scoreLabel?: string
  /** Where this county sits among all scored counties for the current
   *  metric. Rendered as "rank N of M" under the score. */
  scoreRank?: { rank: number; total: number } | null
  /** Full ranked list of counties for the rank-explorer view (where
   *  does THIS county fit in the global ranking). Rendered in the
   *  rail's 'rank' view. Falls back to BLO default when no query
   *  is active. */
  rankCounties?: RankRow[]
  /** Phase 4h: dedicated list for the rankings view (top-N for the
   *  active query). Distinct from rankCounties because this one
   *  ALWAYS reflects the current query — no BLO fallback — and is
   *  region-filtered upstream. Only populated when a query is active. */
  rankingsCounties?: RankRow[]
  /** GEOID of the currently-inspected county — highlighted in the rank list. */
  currentGeoId?: string | null
  /** Phase 4h: rankings view (new 4th view). When the parent decides
   *  the rail's default view should be 'rankings' (mobile, query active,
   *  no inspect target), it sets initialView to 'rankings' and the rail
   *  auto-opens there. The rail still respects user navigation after.
   *
   *  P15-2 added 'rank': the national leaderboard used to be reachable
   *  only by inspecting a county and then clicking the grey "rank 412th
   *  of 3,144" line, which is the best zero-setup thing on the map
   *  hidden behind the one gesture nobody makes. The parent now asks
   *  for 'rank' directly — with no county inspected and no query — and
   *  the rail opens on the list from the top. */
  initialView?: 'detail' | 'rankings' | 'rank' | null
  /** Active-query descriptor shown in the rankings view header
   *  (e.g. "Black Homeownership"). Mirrors the LensHeader descriptor. */
  queryDescriptor?: string
  /** v-model:selected-state — single-state dropdown filter for the
   *  rankings view. Empty string = no filter. */
  selectedState?: string
  /** Phase 4h: trimmed top-N count for the rankings view (the LLM
   *  may have set a limit). When provided, only the first N rows of
   *  rankCounties render. */
  rankingsLimit?: number | null
  /** Optional land-for-sale CTA state. When omitted, no CTA renders.
   *  When present, the rail surfaces a "Find land for sale" button and
   *  reports its current loading/result/empty state back to the user.
   *  When `results` is non-empty the rail can swap into a listings
   *  view (third view, after detail and rank). */
  landSearch?: {
    loading: boolean
    /** True after the user has run at least one search this session. */
    attempted: boolean
    /** The search could not be run (service down or not configured): say
     *  so, and do not call it "no listings". */
    failed?: boolean
    /** Disable button (e.g. no county selected, no API key). */
    disabled?: boolean
    resultCount: number
    /** Listing records (RentCast shape — kept loose since the rail only
     *  reads a few fields and the parent owns the canonical type). */
    results: Array<{
      id: string
      formattedAddress: string
      price: number
      lotSize?: number | null
      daysOnMarket?: number | null
      listingOffice?: { website?: string } | null
    }>
    /** Currently-selected listing id (set by either a card click or a
     *  marker click on the map). Drives the --selected card style and
     *  the auto-scroll-into-view in the listings list. */
    selectedListingId?: string | null
  } | null
}>()

const emit = defineEmits<{
  prev: []
  next: []
  exit: []
  'view-details': []
  'update:selectedState': [value: string]
  'view-rank': []
  'select-county': [geoId: string]
  'search-land': []
  'clear-land': []
  'select-listing': [listingId: string]
  'hover-listing': [listingId: string | null]
  'download-listings': []
}>()

import { computed, ref, watch, nextTick } from 'vue'
// DP-A9.4: imported rather than relied on as a global, like `CountyModal`
// does — a spec mounts this rail without the router plugin.
import { RouterLink } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import AddToSetControl from '@/components/AddToSetControl.vue'
import LeaveForPlaceReport from '@/components/LeaveForPlaceReport.vue'
import PlaceToggle from '@/components/PlaceToggle.vue'
import { stateCodeFor } from '@/config/stateFips'

/** A visitor sees who published a number; the dataset's page is the team's. */
const { internalUser } = useAuth()

/** RF-3: "Fulton County, GA", for the question the place report asks first.
 *  The public map hands the state over on its own line; a pane's county name
 *  already ends in it and its `stateName` is empty. */
const placeCounty = computed(() =>
  [props.countyName, stateCodeFor(props.stateName) || props.stateName].filter(Boolean).join(', '),
)
const scoreScale = computed(() => props.scoreScale ?? 5)
const scoreLabel = computed(() =>
  props.scoreLabel ?? (props.scoreScale === 100 ? 'Your score' : 'BLO Livability Index'),
)

const rankCounties = computed(() => props.rankCounties ?? [])

// View mode: detail (default), rank (county-ranking list), listings
// (land-for-sale results), or rankings (Phase 4h — top-N for the
// active query, the rail's default surface on mobile when a query is
// active and no county is inspected).
const view = ref<'detail' | 'rank' | 'listings' | 'rankings'>(
  props.initialView === 'rankings' || props.initialView === 'rank'
    ? props.initialView
    : 'detail'
)
// React to parent-driven initialView changes (e.g. user inspects then
// closes; parent flips initialView back to 'rankings' so the rail
// returns to the rankings surface instead of disappearing).
// P15-2: 'rank' arrives the same way — the parent opens the rail and
// asks for the leaderboard in the same tick, so this watch is what
// actually gets us there on a second and third opening (the ref
// initialiser above only runs on the first mount).
watch(() => props.initialView, (next) => {
  if ((next === 'rankings' || next === 'rank') && view.value === 'detail') {
    view.value = next
  }
})

/** P15-2: the rail IS the national leaderboard right now — opened into
 *  the rank list with nothing inspected (the welcome overlay's rankings
 *  door, P15-3). Distinct from the same list reached from a county,
 *  which keeps its Back arrow and its highlighted row; here there is no
 *  county behind the list and `currentGeoId` is null, so no row
 *  highlights and the list stays at the top. */
const standaloneRank = computed(() => view.value === 'rank' && !props.currentGeoId)

/** What this rail is, in the one word its aria-labels need. Three
 *  surfaces share this component and P15-2 added the third, so the
 *  labels can no longer be constants: a bare national leaderboard read
 *  out as "County details", with a × that closes county details
 *  nobody started, is wrong in the one place nobody looks. */
const surface = computed<'walkthrough' | 'rankings' | 'details'>(() => {
  if (props.mode === 'walk') return 'walkthrough'
  return standaloneRank.value ? 'rankings' : 'details'
})

/** Two-way binding for the state-dropdown filter, threaded through
 *  v-model:selected-state on the parent. */
const selectedState = computed({
  get: () => props.selectedState ?? '',
  set: (v: string) => emit('update:selectedState', v),
})

/** Phase 4h: rankings view sources from a separate list than the rank-
 *  explorer. railRankingsCounties (parent) reflects the active query
 *  with region filter applied; the rank-explorer's BLO fallback
 *  (rankCounties) is intentionally NOT used here so single-layer
 *  queries don't fall back to the global BLO leaderboard. */
const rankingsSourceRows = computed(() => props.rankingsCounties ?? [])

/** Rankings view rows = filtered + sliced by limit. The rail's local
 *  single-state dropdown is the only filter applied here; the parent
 *  has already applied the chat-set regionStates filter. */
const rankingsRows = computed(() => {
  const all = rankingsSourceRows.value
  const sFilter = selectedState.value.trim().toUpperCase()
  const filtered = sFilter
    ? all.filter(r => r.stateAbbr.toUpperCase() === sFilter)
    : all
  const lim = props.rankingsLimit
  return typeof lim === 'number' && lim > 0 ? filtered.slice(0, lim) : filtered
})

/** Unique state abbreviations available in the rankings source set,
 *  sorted alphabetically. Drives the dropdown. */
const availableStateOptions = computed(() => {
  const seen = new Set<string>()
  for (const r of rankingsSourceRows.value) {
    if (r.stateAbbr) seen.add(r.stateAbbr.toUpperCase())
  }
  return Array.from(seen).sort()
})

// Stat row that's been tapped to expand its source-tooltip inline.
// On desktop the title attribute handles hover; on touch there's no
// hover, so we fall back to tap-to-toggle. Same single source of
// truth (stat.tooltip) renders either way.
const expandedStatId = ref<string | null>(null)
function toggleStatTooltip(layerId: string): void {
  expandedStatId.value = expandedStatId.value === layerId ? null : layerId
}
// Collapse the expanded stat whenever the inspected county changes —
// otherwise the previous county's expanded source label would persist
// over the new county's stat row.
watch(() => props.currentGeoId, () => {
  expandedStatId.value = null
})

// Mobile-only collapse state. The rail covers ~half the screen on
// mobile by default; users want to peek at the map without losing
// the inspect context. Collapsed = just the header bar with county
// name; tap the chevron to expand back.
const collapsed = ref(false)
// Whenever a different county is opened, expand the rail so the user
// sees the new context immediately. Without this, a user who collapsed
// for one county would have to manually expand for every subsequent one.
watch(() => props.currentGeoId, () => {
  collapsed.value = false
})
// Switching to rank or listings view should also expand — those views
// have no value collapsed.
watch(view, () => {
  collapsed.value = false
})

// Reset to detail whenever the rail closes — reopening should never
// land on the rank or listings view.
watch(() => props.visible, (open) => {
  if (!open) view.value = 'detail'
})
// Reset to detail when the inspected county changes via external means
// (e.g. user clicked another county on the map). Picking from the rank
// list is handled separately via onPickRow().
watch(() => props.currentGeoId, (newId, oldId) => {
  if (oldId != null && newId !== oldId) view.value = 'detail'
})
// Two-way listings view sync against the result count:
//   - 0 → N (search just returned): auto-swap to listings IF the user
//     is on detail. Skips the redundant "view N listings →" click.
//     Only if on detail — don't yank them off the rank view if they're
//     mid-browse.
//   - N → 0 (clearSearch, county switch): if listings view is open,
//     bounce back to detail so they're not staring at an empty scroll.
watch(() => props.landSearch?.results.length ?? 0, (n, prev) => {
  if (n > 0 && (prev ?? 0) === 0 && view.value === 'detail') {
    view.value = 'listings'
  } else if (view.value === 'listings' && n === 0) {
    view.value = 'detail'
  }
})
// Marker-click selections that fire while the rail is on detail (e.g.
// the user backed out and is reading stats, then clicks a pin) should
// take them to the listings view to see the highlighted card. Skips
// rank for the same reason as above.
watch(() => props.landSearch?.selectedListingId, (id) => {
  if (id && view.value === 'detail') view.value = 'listings'
})

const railEl = ref<HTMLElement | null>(null)
const rankListEl = ref<HTMLOListElement | null>(null)
const listingsListEl = ref<HTMLUListElement | null>(null)

/**
 * P15-3: take the keyboard, for a host that has just opened this rail from
 * somewhere else on the page.
 *
 * The welcome overlay's other two doors hand focus to the prompt box and to
 * the first layer checkbox. The rankings door had nothing to hand it to, so
 * it left focus on the `<body>` the dismissed overlay dropped it to and a
 * keyboard reader had to Tab the length of the document to reach the
 * leaderboard they had just asked for.
 *
 * Focus lands on the rail itself rather than on a control inside it. The
 * first control is the collapse chevron, which announces "Collapse rankings"
 * and says nothing about what just opened; the first meaningful one is a
 * rank row, which starts a reader inside a list whose heading they have not
 * heard. The container carries the role and the label, so it is read as what
 * it IS before any control — the same reasoning `WelcomeOverlay` uses for
 * focusing its panel rather than its first button, and the APG's rule for a
 * region that scrolls, which `.county-rail` does. `tabindex="-1"` over `0`
 * because this is a destination for a host handing focus over, not a new
 * stop in the Tab order of every rail on the map.
 *
 * Async because the rail is `v-if`'d on a prop the caller has only just set:
 * there is no element to focus until that render has happened, and making
 * the host wait for it would be making the host know that.
 */
async function focus(): Promise<void> {
  await nextTick()
  railEl.value?.focus()
}

defineExpose({ focus })

function scrollCurrentRowIntoView(): void {
  if (view.value !== 'rank' || !props.currentGeoId || !rankListEl.value) return
  const el = rankListEl.value.querySelector(`[data-geoid="${props.currentGeoId}"]`) as HTMLElement | null
  if (el) el.scrollIntoView({ block: 'center', behavior: 'auto' })
}

/** Scroll the selected listing card into view when the selection changes
 *  via a marker click on the map (so the user sees what they just
 *  picked). Smooth so it doesn't feel like a jump-cut. */
function scrollSelectedListingIntoView(): void {
  const id = props.landSearch?.selectedListingId
  if (view.value !== 'listings' || !id || !listingsListEl.value) return
  const el = listingsListEl.value.querySelector(`[data-listing-id="${id}"]`) as HTMLElement | null
  if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

watch(view, (v) => {
  if (v === 'rank') nextTick(scrollCurrentRowIntoView)
  if (v === 'listings') nextTick(scrollSelectedListingIntoView)
})
watch(() => props.landSearch?.selectedListingId, () => {
  nextTick(scrollSelectedListingIntoView)
})

function onPickRow(geoId: string): void {
  emit('select-county', geoId)
  // Auto-return to detail view on selection so the user immediately sees
  // the new county's stats. They can re-open rank to keep browsing.
  view.value = 'detail'
}

/** Normalize a realtor-website URL so it always opens externally. The
 *  RentCast feed sometimes returns bare domains like "bkrealty.com"
 *  with no protocol; the browser then resolves them as relative URLs
 *  and lands the user at localhost:5173/bkrealty.com. Returns null
 *  when the URL is missing/empty/javascript: so the template can hide
 *  the link cleanly. */
function normalizeRealtorUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = String(raw).trim()
  if (!trimmed) return null
  // Drop dangerous schemes outright.
  if (/^javascript:/i.test(trimmed)) return null
  // Already absolute? Pass through.
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  // Otherwise prepend https:// so the link opens externally.
  return `https://${trimmed.replace(/^\/+/, '')}`
}

/** "1st", "2nd", "3rd", "1,234th" — small contextual ordinal label. */
function formatRank(n: number): string {
  const v = n % 100
  if (v >= 11 && v <= 13) return `${n.toLocaleString()}th`
  switch (n % 10) {
    case 1: return `${n.toLocaleString()}st`
    case 2: return `${n.toLocaleString()}nd`
    case 3: return `${n.toLocaleString()}rd`
    default: return `${n.toLocaleString()}th`
  }
}

// (Defined above near the prop block; nothing to add.)
</script>

<style scoped>
.county-rail {
  position: fixed;
  top: 80px;
  right: 16px;
  bottom: 16px;
  width: 320px;
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  overflow-y: auto;
  background: var(--blo-cream, #f7f4ee);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.08);
  border-radius: 12px;
  animation: rail-slide-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

/**
 * DP-D3 (DW-6): the same rail, inside a pane's box.
 *
 * Every viewport offset is dropped and nothing is stacked above the page:
 * the rail fills the box its host positions it in, so it scrolls with the
 * page the pane is on instead of hanging over it. The slide-in goes too —
 * it is an overlay's entrance, and this one is part of the panel.
 */
.county-rail--inline {
  position: static;
  top: auto;
  right: auto;
  bottom: auto;
  left: auto;
  width: 100%;
  max-height: 100%;
  z-index: auto;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
  animation: none;
}

.rail-eyebrow {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: var(--blo-text-micro);
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}

@keyframes rail-slide-in {
  from { opacity: 0; transform: translateX(20px); }
  to   { opacity: 1; transform: translateX(0); }
}

.rail-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.rail-rank {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 22px;
  font-weight: 700;
  color: var(--blo-green-deep, #1f7a2e);
  line-height: 1;
}
.rail-rank-of {
  font-family: ui-sans-serif, system-ui, sans-serif;
  font-size: 13px;
  font-weight: 400;
  color: var(--blo-stone, #6b6560);
  margin-left: 2px;
}

.rail-exit {
  background: transparent;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  width: 28px;
  height: 28px;
  border-radius: 999px;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  color: var(--blo-stone, #6b6560);
  padding: 0;
}
.rail-exit:hover {
  color: var(--blo-ink, #111);
  border-color: var(--blo-stone-soft, #9a948e);
}

/* Header right-side cluster: collapse + close. Spaced so they don't
   crowd each other on either platform. */
.rail-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* Collapse toggle — desktop hides this entirely (the rail is a
   sidebar so collapsing makes no spatial sense). Mobile shows it
   between the eyebrow/back-button and the close X. */
.rail-collapse {
  display: none;
  background: transparent;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  width: 28px;
  height: 28px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  color: var(--blo-stone, #6b6560);
  padding: 0;
}
.rail-collapse:hover {
  color: var(--blo-ink, #111);
  border-color: var(--blo-stone-soft, #9a948e);
}

/* County name surfaced into the header strip when collapsed —
   gives the bar visible context instead of being just two
   buttons floating at the bottom of the screen. Hidden in the
   expanded state (the body header carries the name). */
.rail-header-county {
  display: none;
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 14px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  margin-left: 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1 1 auto;
  min-width: 0;
}

.rail-county {
  margin: 4px 0 0;
}
.rail-county-name {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 24px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  margin: 0 0 2px;
  line-height: 1.15;
}
.rail-state {
  font-size: 13px;
  color: var(--blo-stone, #6b6560);
  margin: 0;
  letter-spacing: 0.02em;
}

.rail-score {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  background: white;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
}
.rail-score-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.rail-score-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}
.rail-score-value {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 28px;
  font-weight: 700;
  color: var(--blo-green-deep, #1f7a2e);
  line-height: 1;
}
.rail-score-unit {
  font-family: ui-sans-serif, system-ui, sans-serif;
  font-size: 13px;
  font-weight: 500;
  color: var(--blo-stone, #6b6560);
  letter-spacing: 0.02em;
}
/* Subtle ordinal rank — same row as score, smaller, ink-soft. Now a
   button that opens the full ranking explorer; the right-arrow + hover
   underline read as "click for more" without overwhelming the headline. */
.rail-score-rank {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-end;
  background: transparent;
  border: none;
  padding: 2px 0;
  font-family: inherit;
  font-size: 11px;
  font-feature-settings: "tnum";
  color: var(--blo-stone, #6b6560);
  letter-spacing: 0.02em;
  cursor: pointer;
  border-radius: 4px;
}
.rail-score-rank:hover {
  color: var(--blo-ink, #111);
  text-decoration: underline;
}
.rail-score-rank:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: 2px;
}
.rail-score-rank-arrow {
  font-size: 10px;
  opacity: 0.7;
  transition: transform 120ms ease;
}
.rail-score-rank:hover .rail-score-rank-arrow {
  transform: translateX(2px);
  opacity: 1;
}

/* DP-B5: the Add sits after the value, on the same line when there is room
   and wrapping under it when there is not — the rail is a narrow panel over
   a map and the number is what the row is for. */
.rail-stat-add {
  flex: 0 0 auto;
}

.rail-stats {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  background: var(--blo-cream-divider, #e0d9ca);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
  overflow: hidden;
}
.rail-stat {
  display: flex;
  flex-direction: column;
  padding: 8px 12px;
  background: white;
  font-size: 13px;
  /* Phase 4f: subtle left border carries the good/bad signal without
     making the row feel "highlighted." Default neutral state has no border. */
  border-left: 3px solid transparent;
  /* help cursor reinforces the title-tooltip affordance on desktop;
     also doubles as a tappable affordance on touch where the row
     toggles an inline source label. */
  cursor: help;
}
/* The label/value row that used to be the .rail-stat itself — now
   wrapped inside .rail-stat so we can append the expanded tooltip
   below it on tap (mobile) without breaking the flex layout. */
.rail-stat-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
/* Comparison vs national average — color tinted from the BLO palette. */
.rail-stat--good {
  border-left-color: var(--blo-green-deep, #1f7a2e);
  background: linear-gradient(to right, rgba(31, 122, 46, 0.045), white 60%);
}
.rail-stat--bad {
  border-left-color: #c0392b;
  background: linear-gradient(to right, rgba(192, 57, 43, 0.045), white 60%);
}
.rail-stat-label {
  color: var(--blo-ink-soft, #2a2a2a);
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}
/* DP-A9.4: the glyph is a button now, so it needs a button's reset — and a
   focus ring, since reaching it by keyboard is the point. */
.rail-stat-info {
  font: inherit;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  line-height: 1;
}
.rail-stat-info:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: 2px;
  border-radius: 2px;
}

/* DP-A9.4: the link out to the dataset's own page, inside the expanded note. */
.rail-stat-source {
  display: inline-block;
  margin-top: 4px;
  font-size: var(--blo-text-micro);
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: none;
}
.rail-stat-source:hover,
.rail-stat-source:focus-visible {
  text-decoration: underline;
}

/* Tiny ⓘ glyph next to label — discoverability hint that the row has a
   tooltip with the dataset source. Faint by default; row hover lifts it
   to a readable opacity so it doesn't clutter the at-rest layout. */
.rail-stat-info {
  font-size: 10px;
  color: var(--blo-stone-soft, #9a948e);
  opacity: 0.55;
  transition: opacity 0.12s ease, color 0.12s ease;
  cursor: help;
}
.rail-stat:hover .rail-stat-info {
  opacity: 1;
  color: var(--blo-stone, #6b6560);
}
.rail-stat-value {
  color: var(--blo-ink, #111);
  font-weight: 600;
  font-feature-settings: "tnum";
  text-align: right;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
/* Tiny pip beside the value — reinforces the row tint with a glance-readable dot. */
.rail-stat-pip {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}
.rail-stat--good .rail-stat-pip {
  background: var(--blo-green-deep, #1f7a2e);
}
.rail-stat--bad .rail-stat-pip {
  background: #c0392b;
}
/* Expanded source tooltip — shown when the user taps a stat row on
   touch (where the title attribute doesn't fire). Inline so the rail
   doesn't need an absolute-positioned popover competing with the
   peek/expanded states. */
.rail-stat-tooltip {
  margin: 6px 0 0;
  padding: 6px 8px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--blo-stone, #6b6560);
  background: var(--blo-cream, #f7f4ee);
  border-radius: 4px;
  white-space: pre-line;
}
.rail-stat--expanded .rail-stat-info {
  color: var(--blo-ink-soft, #2a2a2a);
  opacity: 1;
}

/* A line of its own, in the shape of the county's other actions beside it. */
.rail-place-toggle {
  flex: 1 1 100%;
}
.rail-place-toggle :deep(.place-toggle-btn) {
  padding: 6px 12px;
  font-weight: 600;
  border-color: var(--blo-green-deep, #1f7a2e);
  border-radius: 999px;
}

/* DP-D3: the two ways out of a county — its place report and the full
   details — on one line, so neither reads as the only one. */
.rail-exits {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 10px 0 12px;
}

.rail-place {
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  text-decoration: none;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
}
.rail-place:hover {
  border-color: var(--blo-stone-soft, #9a948e);
}

.rail-details {
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  background: transparent;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  cursor: pointer;
}
.rail-details:hover {
  border-color: var(--blo-stone-soft, #9a948e);
}

/* Land-for-sale CTA. Bordered like the county's other actions: the map's one
   filled control is Ask. */
.rail-land {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}
.rail-land-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  align-self: flex-start;
  padding: 9px 16px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  background: transparent;
  border: 1px solid var(--blo-green-deep, #1f7a2e);
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.15s ease;
}
.rail-land-btn:hover:not(:disabled) {
  background: var(--blo-green-soft, rgba(55, 179, 74, 0.12));
}
.rail-land-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.rail-land-icon {
  font-size: 14px;
  line-height: 1;
}
.rail-land-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--blo-cream-divider, #e0d9ca);
  border-top-color: var(--blo-green-deep, #1f7a2e);
  border-radius: 50%;
  animation: rail-land-spin 0.7s linear infinite;
}
@keyframes rail-land-spin {
  to { transform: rotate(360deg); }
}
.rail-land-result,
.rail-land-empty {
  margin: 0;
  font-size: var(--blo-text-eyebrow);
  color: var(--blo-stone, #6b6560);
}
.rail-land-clear {
  margin-left: 8px;
  padding: 0;
  font: inherit;
  color: var(--blo-green-deep, #1f7a2e);
  background: transparent;
  border: none;
  text-decoration: underline;
  cursor: pointer;
}
.rail-land-clear:hover {
  color: #154e1e;
}
.rail-land-open {
  padding: 0;
  font: inherit;
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  background: transparent;
  border: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.rail-land-open:hover {
  color: #154e1e;
}
.rail-land-open-arrow {
  transition: transform 0.15s ease;
}
.rail-land-open:hover .rail-land-open-arrow {
  transform: translateX(2px);
}

/* ---- Listings view ---- */
.rail-listings-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
}
.rail-listings-eyebrow {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: var(--blo-text-micro);
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}
.rail-listings-title {
  margin: 0;
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 18px;
  font-weight: 600;
  color: var(--blo-ink, #111);
}
.rail-listings-sub {
  margin: 2px 0 0 0;
  font-size: var(--blo-text-eyebrow);
  color: var(--blo-stone, #6b6560);
}
.rail-listings-csv {
  padding: 0;
  margin-left: 4px;
  font: inherit;
  color: var(--blo-green-deep, #1f7a2e);
  background: transparent;
  border: none;
  text-decoration: underline;
  cursor: pointer;
}
.rail-listings-csv:hover {
  color: #154e1e;
}
/* Pass-through note clarifying the Realtor link goes to the
   broker's site, not the property page. Compact, low-weight, sits
   between the count line and the listings list. */
.rail-listings-note {
  margin: 8px 0 0;
  padding: 6px 8px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--blo-stone, #6b6560);
  background: var(--blo-cream, #f7f4ee);
  border-left: 2px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 4px;
}
.rail-listings-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  /* room for scrollbar */
  padding-right: 2px;
}
.rail-listing-card {
  display: flex;
  flex-direction: column;
  /* Don't let the flex parent squish each card — the list scrolls. */
  flex-shrink: 0;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
  background: white;
  overflow: hidden;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.rail-listing-card:hover {
  border-color: var(--blo-green-deep, #1f7a2e);
  box-shadow: 0 1px 4px rgba(31, 122, 46, 0.08);
}
/* Selected: matches the amber halo on the corresponding pin. The two
   colors (green border + amber accent) are intentionally different
   from each other so the bidirectional pin↔card link reads at a
   glance — "the green-with-amber thing on the map IS the green-with-
   amber thing in the list." */
.rail-listing-card--selected {
  border-color: #d97706;
  background: #fef7e8;
  box-shadow: 0 0 0 2px rgba(217, 119, 6, 0.25);
}
.rail-listing-card--selected:hover {
  border-color: #d97706;
  box-shadow: 0 0 0 2px rgba(217, 119, 6, 0.35);
}
.rail-listing-card-btn {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  padding: 10px 12px 8px;
  font: inherit;
  text-align: left;
  background: transparent;
  border: none;
  cursor: pointer;
}
.rail-listing-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.rail-listing-price {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 14px;
  font-weight: 700;
  color: var(--blo-ink, #111);
  font-feature-settings: "tnum";
}
.rail-listing-days {
  font-size: var(--blo-text-micro);
  color: var(--blo-stone, #6b6560);
  white-space: nowrap;
}
.rail-listing-address {
  font-size: 12px;
  color: var(--blo-ink-soft, #2a2a2a);
  line-height: 1.35;
}
.rail-listing-meta {
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
}
.rail-listing-links {
  display: flex;
  gap: 12px;
  padding: 6px 12px 9px;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
  background: var(--blo-cream, #f7f4ee);
}
.rail-listing-link {
  font-size: 11px;
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: none;
}
.rail-listing-link:hover {
  text-decoration: underline;
}

.rail-nav {
  display: flex;
  gap: 8px;
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}
.rail-nav-btn {
  flex: 1;
  padding: 8px 12px;
  font-size: 13px;
  font-weight: 600;
  background: white;
  color: var(--blo-ink, #111);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
  cursor: pointer;
}
.rail-nav-btn:hover:not(:disabled) {
  border-color: var(--blo-stone-soft, #9a948e);
}
.rail-nav-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.rail-nav-btn--primary {
  background: var(--blo-green-deep, #1f7a2e);
  color: white;
  border-color: var(--blo-green-deep, #1f7a2e);
}
.rail-nav-btn--primary:hover:not(:disabled) {
  background: var(--blo-ink, #111);
  border-color: var(--blo-ink, #111);
}

/* ============= Rank-view (swap-in inside the rail) ============= */

.rail-back {
  background: transparent;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 10px;
  color: var(--blo-stone, #6b6560);
  cursor: pointer;
  letter-spacing: 0.02em;
}
.rail-back:hover {
  color: var(--blo-ink, #111);
  border-color: var(--blo-stone-soft, #9a948e);
}

.rail-rank-titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
}
.rail-rank-eyebrow {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: var(--blo-text-micro);
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}
.rail-rank-title {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 17px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  margin: 0;
  line-height: 1.2;
}
.rail-rank-sub {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
  font-feature-settings: "tnum";
}

/* Phase 4h rankings view header. Mirrors the rank-titles structure
   but adds a state-dropdown filter beneath. */
.rail-rankings-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
}
.rail-rankings-eyebrow {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: var(--blo-text-micro);
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}
.rail-rankings-title {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 17px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  margin: 0;
  line-height: 1.2;
}
.rail-rankings-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
  font-feature-settings: "tnum";
}
.rail-rankings-state {
  margin-top: 6px;
  align-self: flex-start;
  padding: 4px 8px;
  font: inherit;
  font-size: 12px;
  color: var(--blo-ink, #111);
  background: white;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  cursor: pointer;
}
.rail-rankings-state:focus {
  outline: 2px solid var(--blo-orange-ring, rgba(255, 107, 28, 0.35));
  outline-offset: 1px;
}

/* The rail arriving is the visual signal that focus came with it; a ring
   round a 320px panel is noise on top of it. `WelcomeOverlay.vue:237` drops
   it on its panel for the same reason, and neither element is a tab stop. */
.county-rail:focus {
  outline: none;
}

.rail-rank-list {
  list-style: none;
  margin: 6px -16px -16px;
  padding: 4px 0 0;
  background: white;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
  flex: 1 1 auto;
  overflow-y: auto;
  scroll-behavior: smooth;
}

.rail-rank-row { margin: 0; }
.rail-rank-row-btn {
  display: grid;
  grid-template-columns: 48px 1fr auto;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 7px 16px;
  background: transparent;
  border: none;
  border-left: 3px solid transparent;
  cursor: pointer;
  font-family: inherit;
  font-feature-settings: "tnum";
}
.rail-rank-row-btn:hover {
  background: var(--blo-cream, #f7f4ee);
}
.rail-rank-row--current .rail-rank-row-btn {
  background: var(--blo-green-soft, rgba(55, 179, 74, 0.10));
  border-left-color: var(--blo-green-deep, #1f7a2e);
}
.rail-rank-row-btn:focus-visible {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: -3px;
}

.rail-rank-num {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 12px;
  font-weight: 600;
  color: var(--blo-stone, #6b6560);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.rail-rank-row--current .rail-rank-num {
  color: var(--blo-green-deep, #1f7a2e);
}

.rail-rank-name {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.rail-rank-county {
  font-size: var(--blo-text-caption);
  font-weight: 600;
  color: var(--blo-ink, #111);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rail-rank-state {
  font-size: 10px;
  color: var(--blo-stone, #6b6560);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.rail-rank-score {
  font-size: var(--blo-text-caption);
  font-weight: 600;
  color: var(--blo-ink, #111);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.rail-rank-score-unit {
  font-weight: 500;
  font-size: 10px;
  color: var(--blo-stone, #6b6560);
  margin-left: 1px;
}

@media (max-width: 768px) {
  .county-rail {
    top: auto;
    right: 8px;
    left: 8px;
    bottom: 8px;
    width: auto;
    max-height: 55vh;
    transition: max-height 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
                padding 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .rail-collapse {
    display: inline-block;
  }
  /* Collapsed state: shrink to just the header bar. The body is
     v-show'd off and the padding compresses so the rail reads as
     a single dense strip — gives the user back almost all the
     vertical real estate the expanded rail was eating. */
  .county-rail--collapsed {
    max-height: 60px;
    padding: 10px 12px;
    overflow: hidden;
  }
  .county-rail--collapsed .rail-header {
    border-bottom: none;
    padding-bottom: 0;
  }
  .county-rail--collapsed .rail-header-county {
    display: inline-block;
  }
  /* DP-D3: a phone's rail is a sheet pinned to the bottom of the screen.
     An inline one is not — it is a block of the pane, and the override has
     to be repeated inside the breakpoint or the sheet's offsets win. */
  .county-rail--inline {
    right: auto;
    left: auto;
    bottom: auto;
    width: 100%;
    max-height: 100%;
  }
}
</style>

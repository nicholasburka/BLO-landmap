<template>
  <aside
    class="map-pane"
    :class="{ 'map-pane--expanded': expanded }"
    :data-testid="testid"
    :aria-label="label"
  >
    <header class="pane-head">
      <div class="pane-names">
        <h2 class="pane-title" :title="headerTitle" :data-testid="`${testid}-layer`">{{ headerTitle }}</h2>
        <!-- `note` as a slot, for a host whose line has a control in it. -->
        <div v-if="$slots.note" class="pane-note"><slot name="note" /></div>
        <p v-else-if="note" class="pane-note" :data-testid="`${testid}-note`">{{ note }}</p>
      </div>
      <!-- DW-4: the address box every pane can now mount, beside Expand
           rather than under the Lens — the public map keeps its own place
           strip; this is the server-proxied search P9-11 built for
           `WorkingSetWorkspace`, generalised behind `useAddressSearch`. -->
      <MapAddressSearch
        v-if="addressSearch"
        class="pane-search"
        compact
        placeholder="Find a place"
        :resolve="search.resolve"
        @found="onAddressFound"
        @cleared="search.clear"
      />
      <!-- What a host has to say about the county just pressed. In the header
           because it is the one part of the pane that is on screen whenever
           the map is, expanded or not. -->
      <div v-if="$slots.county" class="pane-county"><slot name="county" /></div>
      <!-- MW-1: expanding is the map getting the room to be worked in, and
           minimizing is the way back to the page — so they are one control in
           two states rather than two buttons, and both are a Show in P9-13's
           sense (free, reversible, nobody else sees it). -->
      <button
        v-if="expanded"
        type="button"
        class="blo-act pane-size"
        :data-testid="`${testid}-minimize`"
        aria-label="Minimize the map"
        @click="emit('minimize')"
      >Minimize</button>
      <button
        v-else
        type="button"
        class="blo-act pane-size"
        :data-testid="`${testid}-expand`"
        aria-label="Expand the map"
        @click="emit('expand')"
      >Expand</button>
      <button
        type="button"
        class="pane-close"
        :data-testid="`${testid}-close`"
        :aria-label="closeLabel"
        @click="emit('close')"
      >✕</button>
    </header>
    <div ref="mapBox" class="pane-map">
      <MapCanvas
        :layers="layers"
        :query="query"
        :data="data"
        :fit="effectiveFit"
        :focus="focus"
        :focus-geo-id="focusGeoId"
        :outlined="outlined"
        :selected-geo-id="selectedGeoId || railGeoId || null"
        :home="home"
        @ready="onReady"
        @county-click="onCountyClick"
        @counties-ready="emit('counties-ready')"
      />
      <!-- P9-10: what a host wants ON the map rather than under it — the
           public map keeps its controls over the canvas (the Lens) and the
           pane had everything stacked below, so a reader scrolled away from
           the map to change what the map showed. The slot is empty by
           default: a host that wants nothing here renders nothing, and the
           canvas is untouched. -->
      <div v-if="$slots.overlay" class="pane-overlay" data-testid="pane-overlay">
        <slot name="overlay" />
      </div>
      <!-- DW-3: the RECORD list, where the public map keeps its Points
           panel — top-right of the canvas, opposite the Lens. A separate
           slot and not a second thing in `overlay` because the two answer
           different questions ("what is drawn" bottom-left, "which one"
           top-right) and want opposite corners; and because a host mounts
           one without the other (the Data tab's pane has a Lens and no
           navigator: the table is the row list there). -->
      <div v-if="$slots.navigator" class="pane-navigator" data-testid="pane-navigator">
        <slot name="navigator" />
      </div>
      <!-- DP-D3 (DW-6): the county rail, in the pane. Its own box rather
           than the `navigator` slot's: a host mounts both (a record list and
           a clicked county are two different answers), and a rail that only
           exists while a county is selected cannot share a slot with a list
           that is always there.

           Gated on a county being SELECTED and nothing else — never on the
           canvas being ready or styled (2660bb1: `isStyleLoaded()` is false
           for a while after the map can be clicked, and a rail gated on it
           opens empty or not at all). A geoid is only ever here because the
           canvas emitted a click, so presence IS the gate. -->
      <div v-if="countyRail && railGeoId" class="pane-rail" :data-testid="`${testid}-rail`">
        <CountyRail
          placement="inline"
          mode="inspect"
          visible
          :county-name="railCountyName"
          state-name=""
          :score="railScore.score"
          :score-scale="railScore.scale"
          :score-rank="railScore.rank"
          :stats="railStats"
          :current-geo-id="railGeoId"
          :place-href="railPlaceHref"
          @exit="railGeoId = ''"
        />
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
/**
 * A map beside the page that asked for it (P6-14).
 *
 * The chrome around `MapCanvas`: a header naming what the map is showing, a
 * Close, an Expand, and the box that gives mapbox-gl a definite height.
 * Nothing else — no state, no breakpoint, no open/close. The host owns
 * whether this is mounted (`v-if`, never `v-show`), which is what keeps a
 * reader who never opens a pane from downloading a county file;
 * `useMapPane` is that switch.
 *
 * MW-1: `expanded` is a CLASS on this element and nothing more. The host must
 * keep the `v-if` on *open*, never on *expanded* — a remount is a second
 * WebGL context, a second county download, and a map that forgets where the
 * reader had panned it. All this component does with the state is paint the
 * class, name the header `<host title> · map`, listen for Escape, and tell
 * mapbox-gl its box moved.
 *
 * Lifted out of `ChatView`, which held all of this inline, so the three
 * "Show on map" call sites get a pane in one element instead of a copy of the
 * chat page's markup each.
 *
 * `MapCanvas` is loaded on demand from in here rather than by every host: it
 * pulls in mapbox-gl and, on mount, the page's two county files (1.07 MB
 * gzipped). A host can therefore import this component normally — it costs
 * its own markup and nothing more until it renders.
 */
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { MapLayerState, MapQueryState, MapDataStore } from '@/composables/useMapState'
import { countyScoreOf, countyStatsOf } from '@/composables/useMapState'
import type { MapFitRequest, MapPadding } from '@/components/MapCanvas.vue'
import type { MapFocus } from '@/lib/mapDeepLinks'
import type { ToolContext } from '@/lib/mapTools'
import MapAddressSearch from '@/components/MapAddressSearch.vue'
import { useAddressSearch } from '@/composables/useAddressSearch'

const MapCanvas = defineAsyncComponent(() => import('@/components/MapCanvas.vue'))
/* DP-D3: loaded on demand for the same reason the canvas is — nine views
   mount this component, and the rail (with its Add-to-set control) is markup
   only one of them has asked for so far. */
const CountyRail = defineAsyncComponent(() => import('@/components/CountyRail.vue'))

const props = withDefaults(
  defineProps<{
    /** Which layers are on. From `useMapState()` — the same object for the
     *  life of the pane, which an inline literal would not be. */
    layers: MapLayerState
    /** What is ranked, filtered and framed. From `useMapState()`. */
    query: MapQueryState
    /** The host page's county data store, so one page is one download. */
    data?: MapDataStore
    /** Frame this. A page's own filtered rows, or a point layer's extent. */
    fit?: MapFitRequest | null
    /** Zoom to one county — a place, a single row. */
    focusGeoId?: string | null
    /**
     * MW-2: the one RECORD this pane was opened on — a row in a point layer,
     * named by its label. The canvas flies to it and opens its popup once
     * that layer's features have landed. Null for a pane opened on a layer
     * rather than on a record.
     */
    focus?: MapFocus | null
    /**
     * MW-1: fill the content area under the site header and the library
     * strip. A class, never a remount: the host keeps this pane mounted
     * (`v-if` on open, not on expanded) so expanding costs no second WebGL
     * context and no second county download.
     */
    expanded?: boolean
    /** Header text. Defaults to the name of the layer being drawn. */
    title?: string
    /** A second line saying what the map is framed on ("18 of 3,142
     *  counties"), when the subset is the point of opening it. */
    note?: string
    /** `data-testid` of the pane; the title and the Close derive theirs from
     *  it (`<testid>-layer`, `<testid>-close`, `<testid>-note`). */
    testid?: string
    /** The landmark's accessible name. */
    label?: string
    closeLabel?: string
    /**
     * DW-4: mount `MapAddressSearch` in the header, wired through
     * `useAddressSearch` to this pane's own `layers`/`query`/`data` — the
     * same server-proxied search `WorkingSetWorkspace` mounted on its own.
     * Off by default: below this component's 1024px breakpoint the pane
     * does not exist at all, and a host with no internal user has nothing
     * to search against.
     */
    addressSearch?: boolean
    /**
     * DP-D3 (DW-6): mount the public map's own county rail inside this pane.
     *
     * Off by default, and a host opts in — a pane opened on one record or on
     * one place has nothing a county rail would answer, and a rail nobody
     * asked for is a panel over the map. The rail is fed from THIS pane's
     * state (`countyStatsOf`, `countyScoreOf` over the same `layers`/`query`
     * every other thing in here reads), so it says what this map is drawing
     * and not what the public map is.
     */
    countyRail?: boolean
    /**
     * DP-D3: where the rail's "Place report" goes, by GEOID. Defaults to
     * `/place?geoid=<geoid>`; a host with a way back worth carrying passes
     * its own (see `CountyRail.placeHref`).
     */
    placeHref?: (geoId: string) => string
    /** Counties to outline on the map: a set's marked places. */
    outlined?: readonly string[]
    /** The county the host has selected, highlighted on the map. The rail's
     *  own county is highlighted without it. */
    selectedGeoId?: string | null
    /** The room to leave when the map opens on the whole country. */
    home?: MapPadding
  }>(),
  {
    data: undefined,
    fit: null,
    focusGeoId: null,
    focus: null,
    expanded: false,
    title: '',
    note: '',
    testid: 'map-pane',
    label: 'Map',
    closeLabel: 'Close the map',
    addressSearch: false,
    countyRail: false,
    placeHref: undefined,
    outlined: () => [],
    selectedGeoId: null,
    home: 16,
  },
)

const emit = defineEmits<{
  /** The X was pressed. The host closes the pane; this component does not
   *  decide its own existence. */
  (e: 'close'): void
  /** MW-1: Expand was pressed. The host (which owns the URL) sets `expanded`. */
  (e: 'expand'): void
  /** Minimize was pressed, or Escape while expanded. */
  (e: 'minimize'): void
  /** The canvas has a map, and this is what drives it. */
  (e: 'ready', ctx: ToolContext): void
  (e: 'county-click', geoId: string): void
  (e: 'counties-ready'): void
  /** DW-4: an address resolved to a place, so a host may react — inspect the
   *  county, say where the reader landed, whatever its own search never did. */
  (e: 'address-found', place: { geoId: string | null; countyLabel: string; center: [number, number] }): void
}>()

/**
 * DW-4: the pane's own address search, over its own `layers`/`query`/`data`
 * — built once, regardless of whether `addressSearch` is on, since a prop
 * flip must not remount the box that is about to appear.
 */
const search = useAddressSearch({ layers: props.layers, query: props.query, data: props.data })

/** A host-provided `fit` wins until the search produces one of its own; once
 *  the reader clears the search, this falls back to the host's again. */
const effectiveFit = computed(() => search.fit.value ?? props.fit)

function onAddressFound(place: { center: [number, number]; geoId: string | null }): void {
  emit('address-found', { geoId: place.geoId, countyLabel: search.label.value, center: place.center })
}

// --- DP-D3 (DW-6): the county rail, inside the pane -------------------------
//
// The rail is a panel with no opinions: whoever shows one hands it a county's
// name, its score and a formatted row per measure. The public map built those
// inline, which is why the set page could not mount the component and grew a
// drawer of its own instead. Here they come from `countyStatsOf` and
// `countyScoreOf` over THIS pane's `layers`/`query` — the same two objects
// `PaneLens` reads — so the rail answers for the map it is standing on.
//
// `county-click` still reaches the host either way: a host may want to react
// to the same press (highlight its row, say which county) and must not have
// to choose between its own behaviour and the rail.

/** The county the rail is open on. '' is closed, which is also the state the
 *  rail's own × returns it to. */
const railGeoId = ref('')

function onCountyClick(geoId: string): void {
  if (props.countyRail) railGeoId.value = geoId
  emit('county-click', geoId)
}

/** "Acadia Parish, LA" — the one label this map knows how to make. The rail's
 *  separate `stateName` line stays empty rather than being guessed at: the
 *  abbreviation is already in the name, and a second, fuller state name is a
 *  fact the pane's state does not carry. */
const railCountyName = computed(() => props.layers.countyLabel(railGeoId.value))

const railStats = computed(() => countyStatsOf(props.layers, railGeoId.value))
const railScore = computed(() => countyScoreOf(props.layers, props.query, railGeoId.value))

/** DP-D3: the place report for the county on screen. A host's own builder
 *  first — it may have a way back worth carrying (DP-D4) — and otherwise the
 *  plain report. */
const railPlaceHref = computed(() =>
  railGeoId.value
    ? (props.placeHref?.(railGeoId.value) ?? `/place?geoid=${encodeURIComponent(railGeoId.value)}`)
    : '',
)

/* A pane closed and reopened on something else must not come back with
   yesterday's county in it. */
watch(
  () => props.countyRail,
  on => {
    if (!on) railGeoId.value = ''
  },
)

/** MW-1: expanded, the header says which page's map this is — the pane is
 *  the whole content area now, so "Sites" alone would not say it is a map. */
/** A host's title first; else what is drawn — a bare point view is named by
 *  its points, not by the index it is not showing; else the scored name. */
const drawnPointNames = computed(() =>
  props.layers.points.value
    .map(id => props.layers.pointDefinitions.value.find(def => def.id === id)?.name)
    .filter((name): name is string => !!name),
)
const headerTitle = computed(() => {
  const scored = props.layers.activeName.value
  const bare = props.query.scoring.value.length === 0 && drawnPointNames.value.length > 0
  const base = props.title || (bare ? drawnPointNames.value.join(', ') : scored)
  return props.expanded ? `${base} · map` : base
})

/**
 * MW-1: the canvas's own tool context, kept so the size change can reach the
 * map.
 *
 * mapbox-gl reads its container's size once and keeps the drawing buffer
 * until it is told otherwise, so a pane that changes shape without saying so
 * paints the old box — stretched, with a dead strip down one side. The
 * context the canvas already emits carries the live map, so nothing new is
 * exposed for this; it is the handle the host gets, used in place.
 *
 * Cast rather than `ref<ToolContext | null>`: the context holds a
 * `mapboxgl.Map`, and letting Vue compute `UnwrapRef` over the mapbox-gl v3
 * class blows TS's instantiation depth (the same cast `ChatView` carries).
 */
const tools = ref(null) as Ref<ToolContext | null>

function onReady(ctx: ToolContext): void {
  tools.value = ctx
  emit('ready', ctx)
}

/**
 * MW-1: Escape minimizes — the way out of a full-screen surface every reader
 * already knows, and the pane is not a dialog, so there is no focus trap to
 * hang it off. The listener exists only while expanded: a pane beside a page
 * must not swallow the Escape that closes a row drawer behind it.
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  emit('minimize')
}

watch(
  () => props.expanded,
  async expanded => {
    if (expanded) window.addEventListener('keydown', onKeydown)
    else window.removeEventListener('keydown', onKeydown)
    // After the class has been written, so mapbox-gl measures the new box.
    await nextTick()
    tools.value?.map?.resize()
  },
  { immediate: true },
)

/** And whenever a host gives the pane a different height: mapbox-gl only
 *  watches the window, which has not re-laid the pane out yet when it asks. */
const mapBox = ref<HTMLElement | null>(null)
const boxSizes = new ResizeObserver(() => tools.value?.map?.resize())
onMounted(() => {
  if (mapBox.value) boxSizes.observe(mapBox.value)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  boxSizes.disconnect()
})
</script>

<style scoped>
/* A column: the header takes what it needs and the map takes the rest, which
   is what gives mapbox-gl a definite height. The host decides how wide. */
.map-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

/* MW-1: the expanded map is STILL A LIBRARY PAGE.
   `top` is the site header plus the library's strip — both stay visible and
   both keep working — so this fills the content area under them and nothing
   else. The host page stays mounted underneath, untouched, which is what
   makes Minimize a way back rather than a re-render.

   z-index 40: over page content (the highest in a view is 30) and under the
   header's own overlays — the search palette at 60, the help drawer at 61 —
   so a reader can still search and navigate with the map open. */
/* Two classes on purpose: a host sizes its own column (`flex: 0 0 26rem` and
   a `height` in `DatasetView`), and a fixed element with both a height and a
   bottom is over-constrained — the height would win and the pane would stop
   220px short of the bottom of the window. This rule outranks any one-class
   host rule, so expanding does not need every host to write an exception. */
.map-pane.map-pane--expanded {
  position: fixed;
  top: var(--blo-chrome-height, 0px);
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 40;
  width: auto;
  max-width: none;
  height: auto;
  min-height: 0;
  /* A host column may set align-self (DatasetView's does: flex-start). A
     fixed box with top AND bottom set only stretches between them when its
     self-alignment is stretch — anything else shrink-wraps it to its header,
     which is exactly the 95px-tall "expanded" pane seen on 2026-12-05. */
  align-self: stretch;
  justify-self: stretch;
  flex: none;
  padding: 10px 16px 16px;
  background: var(--blo-cream, #f7f4ee);
}

/* Expanded, the pane owns the width: the host's column rules no longer
   apply, and a border on three sides would draw a box inside a box. */
.map-pane--expanded .pane-map {
  border-radius: 6px;
}

.pane-size {
  flex: 0 0 auto;
  margin-left: auto;
}

/* DW-4: sits between the title and Expand — `.addr--compact` (scoped to
   `MapAddressSearch`) sets its own flex-basis and width cap; this just gives
   it breathing room from its header neighbours. */
.pane-search {
  margin: 0 8px;
}

.pane-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
}

.pane-names {
  min-width: 0;
}

.pane-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-note {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 8px;
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--blo-stone, #6b6560);
}

.pane-county {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  min-width: 0;
  font-size: 13px;
}

.pane-close {
  flex: 0 0 auto;
  padding: 2px 8px;
  font: inherit;
  font-size: 13px;
  color: var(--blo-ink-soft, #5c564e);
  background: transparent;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
  cursor: pointer;
}

.pane-close:hover {
  color: var(--blo-ink, #111);
  border-color: var(--blo-ink-soft, #5c564e);
}

.pane-map {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
}

/* P9-10: over the canvas, in the same tier the public map's Lens uses.
   Capped and scrollable, because a set with thirty layers must not become a
   panel taller than the map it is covering — and `pointer-events: none` on
   the wrapper keeps the uncovered canvas draggable, with the panel itself
   putting them back. */
.pane-overlay {
  position: absolute;
  top: 10px;
  left: 10px;
  bottom: 10px;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  /* MW-4: bottom-left, where the public map's Lens sits. The panel over a map
     is read against the map, so it belongs in the corner the whole product
     already puts it in — and the mapbox-gl attribution and the zoom controls
     are bottom-right. The column spans the canvas's height (rather than
     hugging its content from the top) only so that the end of it can be
     anchored to the bottom; nothing is drawn in between. */
  justify-content: flex-end;
  max-width: min(18rem, calc(100% - 20px));
  pointer-events: none;
}

.pane-overlay > * {
  pointer-events: auto;
  /* The scroll lives on the panel, not on the spacer column around it: a set
     with thirty layers must not become a panel taller than the map. */
  max-height: 100%;
  overflow-y: auto;
}

/* DW-3: the record navigator, top-right — the corner the public map puts its
   Points panel in, and the opposite one from the Lens, so the two never
   overlap in a pane that mounts both.

   Unlike `.pane-overlay` this box IS the panel rather than a spacer column
   around one, so it keeps its pointer events (it is the list you scroll and
   click) and carries the scroll itself. It spans the canvas's height so a
   five-hundred-row list is capped by the map rather than by its own content.
   `right: 46px` clears mapbox-gl's zoom controls, which are top-right too. */
.pane-navigator {
  position: absolute;
  top: 10px;
  right: 46px;
  bottom: 10px;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  width: min(20rem, calc(100% - 56px));
  overflow-y: auto;
}

/* DP-D3: the county rail's box — top-right of the canvas, where the public
   map keeps its own rail, and inside this pane rather than over the viewport.
   The rail itself is `position: static` in here (`placement="inline"`), so
   this box is the only thing that positions it and the panel scrolls with the
   page the pane is on. */
.pane-rail {
  position: absolute;
  top: 10px;
  right: 46px;
  bottom: 10px;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  width: min(20rem, calc(100% - 56px));
  overflow-y: auto;
}

/* Under the pane's own breakpoint there is no pane at all (`useMapPane`
   closes it), but an expanded pane on a narrow window would still have one —
   and a 320 px panel over a 360 px canvas is the map replaced by a list. */
@media (max-width: 1023px) {
  .pane-navigator,
  .pane-rail {
    display: none;
  }
}
</style>

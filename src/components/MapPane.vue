<template>
  <aside
    class="map-pane"
    :class="{ 'map-pane--expanded': expanded }"
    :data-testid="testid"
    :aria-label="label"
  >
    <header class="pane-head">
      <div class="pane-names">
        <h2 class="pane-title" :data-testid="`${testid}-layer`">{{ headerTitle }}</h2>
        <p v-if="note" class="pane-note" :data-testid="`${testid}-note`">{{ note }}</p>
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
    <div class="pane-map">
      <MapCanvas
        :layers="layers"
        :query="query"
        :data="data"
        :fit="effectiveFit"
        :focus="focus"
        :focus-geo-id="focusGeoId"
        @ready="onReady"
        @county-click="emit('county-click', $event)"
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
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { MapLayerState, MapQueryState, MapDataStore } from '@/composables/useMapState'
import type { MapFitRequest } from '@/components/MapCanvas.vue'
import type { MapFocus } from '@/lib/mapDeepLinks'
import type { ToolContext } from '@/lib/mapTools'
import MapAddressSearch from '@/components/MapAddressSearch.vue'
import { useAddressSearch } from '@/composables/useAddressSearch'

const MapCanvas = defineAsyncComponent(() => import('@/components/MapCanvas.vue'))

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

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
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
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--blo-stone, #6b6560);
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

/* Under the pane's own breakpoint there is no pane at all (`useMapPane`
   closes it), but an expanded pane on a narrow window would still have one —
   and a 320 px panel over a 360 px canvas is the map replaced by a list. */
@media (max-width: 1023px) {
  .pane-navigator {
    display: none;
  }
}
</style>

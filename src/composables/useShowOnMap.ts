/**
 * "Show on map", in place (P6-14).
 *
 * The button used to be a link to `/?layers=…&fit=…`, which lost two things
 * at once: the page you were reading, and the rows you were reading on it. A
 * URL can say *which layer* and *where to look*; it has no way to say *this
 * subset*. `query.only` does (P6-10) — set, it **is** the answer: the counties
 * in it stay saturated, everything else dims, and the frame follows them.
 *
 * So a page offering a submap has to say three things, and they are the same
 * three everywhere: which layers it is showing, which of its own rows are the
 * answer, and where to put the map. This takes them as getters — read off
 * whatever the page already has on screen — and keeps the map matching them
 * for as long as the pane is open. Filter the table, turn a page, toggle a
 * layer: the map follows, because it is a view of the page and not a copy of
 * it.
 *
 * The chrome is `MapPane.vue`; the open/close switch is `useMapPane`. This is
 * the wiring between a page's selection and a map's state.
 *
 *   const shown = computed(() => rows.value.map(r => r.geoId))
 *   const map = useShowOnMap({
 *     layers: () => [layer.value.id],
 *     only: () => shown.value,
 *   })
 *   // template: <button @click="map.open()"> and
 *   //           <MapPane v-if="map.isOpen.value" :layers="map.state.layers" …>
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { useMapPane, type MapPaneRoute, type MapPaneToggle } from '@/composables/useMapPane'
import { useMapState, type MapState } from '@/composables/useMapState'
import { isInternalLayerId } from '@/lib/internalLayers'
import { boundsForFeatures } from '@/lib/internalFeatureLayers'
import type { MapFitRequest } from '@/components/MapCanvas.vue'
import { parseMapQueryState, type MapFocus } from '@/lib/mapDeepLinks'
import type { ScoringQueryLayer } from '@/types/mapTypes'

/**
 * What a page is showing. Every field is a getter so this reads the page's
 * live state rather than a snapshot; pass `computed`s (or getters over them)
 * so an unchanged selection stays referentially stable and does not re-apply
 * on every tick.
 */
export interface MapSelection {
  /** Layer ids on screen — public ids, `internal-…` county layers, or
   *  `internal-…` point layers, in any mix. */
  layers: () => string[]
  /**
   * The GEOIDs of this page's own rows: the subset the map draws as the
   * answer. `null` (or an empty array) means "the whole layer" — which is the
   * right answer for a page that is not narrowing anything, and the only
   * answer for a page whose rows are not counties.
   */
  only?: () => string[] | null
  /**
   * P9-6a: how much each scored layer counts, when the page is previewing a
   * FORMULA rather than naming layers.
   *
   * Absent (or null) is the default and the common case: every county layer
   * the page names counts the same, because a page that names three layers is
   * asking to see them, not proposing a weighting. A page that *is* proposing
   * one — the weight editor — supplies its terms here, and the choropleth is
   * that formula rather than an average of its ingredients.
   *
   * It supplies weights only. Which ids are scorable at all stays with the
   * geometry dispatch in `apply`, so a formula cannot talk the canvas into
   * scoring a line layer; a scored id this does not mention keeps the equal
   * weight.
   */
  weights?: () => ScoringQueryLayer[] | null
  /** Where to put the map. Defaults to framing `only`; then, for a page that
   *  draws points or lines and no county fill, that layer's own extent; and
   *  otherwise nothing, which leaves the pane on the contiguous US. */
  fit?: () => MapFitRequest | null
}

/** What a host can tell this about the pane itself, rather than about the
 *  page's selection. Passed straight through to `useMapPane`. */
export interface ShowOnMapOptions {
  onClose?: () => void
  /** MW-1: mirror expand/minimize in the host's URL as `?map=full`. */
  route?: MapPaneRoute
}

export interface ShowOnMap extends MapPaneToggle {
  /** This pane's map state — the two objects `MapPane` takes as props. */
  state: MapState
  /** What the canvas should frame, as `MapPane`'s `fit` prop. */
  fit: ComputedRef<MapFitRequest | null>
  /** MW-2: the record the pane was opened on, as `MapPane`'s `focus` prop.
   *  Null for a pane opened on a layer rather than on one of its rows. */
  focus: Ref<MapFocus | null>
  /**
   * Open the pane — and, given a `focus`, on one record of a point layer:
   * the canvas flies to it and opens its popup once that layer's features
   * have landed. Opening with no options clears whatever was focused before,
   * so pressing the header's own button does not reopen yesterday's popup.
   */
  open: (options?: { focus?: MapFocus | null }) => void
  /** Hand the page's current selection to the map. Called for you. */
  sync: () => Promise<void>
}

// --- DP-D4: the score a reader arrived with --------------------------------

/** A map's scoring query, as a page that was linked FROM that map can replay
 *  it: the layer ids, and the weight and direction each was read under. */
export interface CarriedScore {
  layers: string[]
  weights: ScoringQueryLayer[]
}

/**
 * The custom score behind a `?from=` link (DP-D4).
 *
 * A place report opened from the map used to reopen its own pane on the
 * default index, so a reader who had spent ten minutes weighting broadband
 * against hospitals clicked one county and lost the weighting (walkthrough B,
 * step 11). Nothing had to be invented to fix it: since DP-A6 the map writes
 * its layers, weights and directions into its own URL, and MW-3's `from=`
 * already carries that URL — the way back IS the score.
 *
 * So this reads the score out of the way back. '' or a `from` that names no
 * layers answers null, which is the signal to keep today's behaviour: a
 * report reached from the nav, from a search or from a bare link has no score
 * to restore, and the default index is the right thing to show it.
 *
 * Deliberately NOT a fetch of the `map` scratch document. The scratch is the
 * PUBLIC MAP's last state, which is not the same claim: a reader can open a
 * report from a link in a note three days later and would be handed a
 * weighting they do not remember making, attached to a county they did not
 * choose it for. A link says where the reader came from; a scratch only says
 * where they have been.
 */
export function carriedScore(from: string | null | undefined): CarriedScore | null {
  const path = (from ?? '').trim()
  // The same shape `isSafeOriginPath` vouches for: a same-origin relative
  // path, never an absolute URL this page would then read a query off.
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('://')) return null
  const cut = path.indexOf('?')
  if (cut === -1) return null
  const query: Record<string, string> = {}
  for (const [key, value] of new URLSearchParams(path.slice(cut + 1))) query[key] = value
  const carried = parseMapQueryState(query)
  if (carried.layers.length === 0) return null
  return {
    layers: carried.layers,
    weights: carried.layers.map(layerId => {
      const direction = carried.directions[layerId]
      return {
        layerId,
        weight: carried.weights[layerId] ?? 5,
        ...(direction ? { direction } : {}),
      }
    }),
  }
}

/** Two extents, as the canvas would read them: the same four numbers is the
 *  same frame, however many times it has been recomputed. */
function sameBbox(a: readonly number[] | undefined, b: readonly number[] | null): boolean {
  if (!a || !b) return !a && !b
  return a.length === b.length && a.every((n, i) => n === b[i])
}

export function useShowOnMap(selection: MapSelection, options: ShowOnMapOptions = {}): ShowOnMap {
  const state = useMapState()
  const pane = useMapPane(options)

  /** MW-2: the record this pane was opened on. */
  const focus = ref<MapFocus | null>(null)

  /** A point layer's own extent, once its features have landed. */
  const pointFit = ref<MapFitRequest | null>(null)

  /** The part that needs nothing fetched, so the pane's first paint already
   *  names the right layer instead of flashing the default. */
  function apply(): void {
    const ids = selection.layers()
    // P9-1: dispatch on the layer's DECLARED geometry, never on "is it a
    // point". A drawn geometry — point, line or state — has its own source and
    // its own markers; a COUNTY layer is a column of numbers and is the only
    // kind that can be a scoring term.
    //
    // The old split asked only "is this a known point layer", and scored
    // everything else at weight 5. A line layer is not a point, so a working
    // set's transmission lines were scored as though they were county metrics:
    // the set's map drew a choropleth with no legend instead of the set's own
    // layers, and P7-3's line geometry had no branch here at all.
    //
    // An internal id the manifest has not described yet is **held back**, not
    // guessed at. `apply()` runs once before the manifest lands — that is the
    // point of it, so the first paint names the right layer — and the old
    // default for "unknown" was *score it*, which is how the wrong thing got
    // drawn. A public registry id needs no manifest and is scorable at once.
    const drawnIds = new Set(state.layers.pointDefinitions.value.map(d => d.id))
    const countyIds = new Set(state.layers.internalDefinitions.value.map(d => d.id))
    const points: string[] = []
    const scorable: string[] = []
    for (const id of ids) {
      if (drawnIds.has(id)) points.push(id)
      else if (countyIds.has(id)) scorable.push(id)
      else if (!isInternalLayerId(id)) scorable.push(id)
      // else: internal, unclassified — wait for the manifest rather than guess
    }
    const only = selection.only?.() ?? null
    if (scorable.length === 0) {
      // MW-4: nothing of this page's is a column of county numbers, so there
      // is no choropleth to draw — the points go on the bare basemap.
      //
      // `query.apply({ layers: [] })` is what was here, and it is the
      // `set_query_state` tool's "clear the scoring query", which resets to
      // the BLO Livability Index: every pane for a point layer drew the index
      // underneath it, over the whole country, with the Lens saying so. The
      // index is still one switch away in the pane's own layer list.
      state.query.applyBare({ points })
      // A page narrowing counties AND drawing only points is unusual, but it
      // is still its subset: `applyBare` clears it, so say it again.
      if (only && only.length) state.query.only.value = [...only]
    } else {
      // P9-6a: a declared weight wins over the equal default, per layer.
      const weights = new Map((selection.weights?.() ?? []).map(term => [term.layerId, term]))
      state.query.apply({
        layers: scorable.map(layerId => weights.get(layerId) ?? { layerId, weight: 5 }),
        only: only && only.length ? only : null,
        // A page's own rows are the subset; "top N of them" is a question the
        // map asks, not one a table that is already showing them asks.
        limit: null,
        filters: [],
        regionStates: [],
      })
    }
    state.setInternalFeatureLayers(points)
  }

  /** The whole selection, including the parts that need the network: an
   *  `internal-…` id resolves against the manifest, and a point layer's
   *  extent against its features. */
  async function sync(): Promise<void> {
    if (selection.layers().some(isInternalLayerId)) await state.loadInternalLayers()
    apply()
    if (selection.fit) return
    const [firstPoint] = state.layers.points.value
    // County fills cover the country, so a pane that has any opens on the
    // country (`MapPane`'s `home`), whatever is drawn over them. Framing the
    // points instead took the map off that view, and out of the room the
    // host leaves for its panel, as soon as the first point layer landed.
    if (!firstPoint || state.query.scoring.value.length > 0) {
      pointFit.value = null
      return
    }
    const collection = await state.waitForPointData(firstPoint)
    const bbox = collection ? boundsForFeatures(collection.features) : null
    // DP-A9: the SAME extent must stay the same object. `MapCanvas` watches
    // `fit` and re-frames on every change, and a new `{ bbox }` for an
    // unchanged layer is a change — so every `sync()` (one per row click, per
    // filter keystroke, per weight drag) re-fitted the whole point layer.
    if (sameBbox(pointFit.value?.bbox, bbox)) return
    pointFit.value = bbox ? { bbox } : null
  }

  /**
   * MW-2: open on a layer, or on one of its records.
   *
   * The focus is set BEFORE the pane opens, so the canvas mounts with it and
   * flies to the record as soon as the features land — rather than opening on
   * the whole layer and jumping a moment later.
   */
  function open(options?: { focus?: MapFocus | null }): void {
    focus.value = options?.focus ?? null
    pane.open()
    // `isOpen` stays false on a phone, where today's link stands instead.
    // `apply()` paints what is classifiable now; `sync()` fetches the manifest
    // an `internal-…` id needs and applies again — opening must not depend on
    // the watcher below noticing a change that may already have happened
    // (a Map tab opened on a fresh load stayed bare, 2026-12-08).
    if (pane.isOpen.value) {
      apply()
      void sync()
    }
  }

  function close(): void {
    // A closed pane has no record open on it; re-opening it from the page's
    // own button means "show me the layer", not "show me that row again".
    focus.value = null
    pane.close()
  }

  function toggle(): void {
    if (pane.isOpen.value) close()
    else open()
  }

  /** MW-1: expanding a shut pane opens it, so the selection has to go in on
   *  the way — the same thing `open` does, for the same reason. */
  function expand(): void {
    const wasOpen = pane.isOpen.value
    pane.expand()
    if (!wasOpen && pane.isOpen.value) {
      apply()
      void sync()
    }
  }

  // P9-1: when the manifest lands, the classification above changes, so the
  // drawn set has to be recomputed. Watching the definitions makes that a
  // consequence of the data arriving rather than of `sync()` happening to run
  // its second `apply()` — which is the ordering that failed in practice.
  watch(
    [() => state.layers.pointDefinitions.value, () => state.layers.internalDefinitions.value],
    () => {
      if (pane.isOpen.value) apply()
    },
  )

  // While it is open the pane is a live view of the page, not a snapshot of
  // the moment it was opened. Opening it runs this too, which is where the
  // manifest-dependent half of `sync()` happens.
  watch(
    [
      pane.isOpen,
      () => selection.layers(),
      () => selection.only?.() ?? null,
      // P9-6a: dragging a weight changes neither the layers nor the subset, so
      // without this the canvas would keep painting the formula it opened with.
      () => selection.weights?.() ?? null,
    ],
    () => {
      if (pane.isOpen.value) void sync()
    },
  )

  /**
   * What the canvas frames: the page's own request, then a point layer's
   * extent, then the subset the page is showing. Null leaves the viewport
   * where it is.
   *
   * **A focused record outranks all three** (DP-A9). "Show on map" from a row
   * drawer highlighted the row in the entity list and left the viewport over
   * the whole country: `focusEntity` eases to the point at a county-ish zoom,
   * and then this computed handed the canvas the layer's ENTIRE extent, which
   * `applyFit` obediently framed — undoing the ease a few hundred
   * milliseconds after it started. A request for one record is a request to
   * be taken to it, so the frame yields and the ease stands.
   *
   * It yields only while a record is focused. `close()` and a bare `open()`
   * both clear `focus`, so the page's own framing comes straight back.
   *
   * The cost, accepted: a `?row=` naming a record the layer no longer has
   * gets the layer drawn at whatever viewport the map already had, rather
   * than framed. The canvas cannot tell us the label matched nothing
   * (`focusPointByLabel` answers it, inside `MapCanvas`), and one stale link
   * landing unframed is a smaller harm than every row click failing to pan.
   */
  const fit = computed<MapFitRequest | null>(() => {
    if (focus.value) return null
    if (selection.fit) return selection.fit()
    if (pointFit.value) return pointFit.value
    const geoIds = selection.only?.() ?? null
    return geoIds && geoIds.length ? { geoIds } : null
  })

  return { ...pane, open, close, toggle, expand, state, fit, focus, sync }
}

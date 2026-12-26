<template>
  <section class="explore" data-testid="explore-map">
    <template v-if="pane.isOpen.value">
      <MapPane
        class="explore-pane"
        testid="explore-pane"
        :layers="state.layers"
        :query="state.query"
        :data="state.data"
        title="Everything we can draw"
        :note="paneNote"
        label="Explore the library on a map"
        @close="close"
      >
        <template #overlay>
          <!-- DP-C3 placement 4: the same browser, over the same library.
               This was a flat `SetLayerList` of all 234 drawable layers in
               manifest order — the picker a reader opens to find a
               combination worth keeping, with no way to find anything. -->
          <LayerBrowser
            v-if="browserLayers.length"
            surface="explore"
            density="compact"
            search-label="Search every layer"
            :layers="browserLayers"
            :selected="chosen"
            :rollup-rows="state.layers.drawnRows.value"
            class="explore-browser"
            data-testid="explore-layer-browser"
            @toggle="onToggle"
            @set-view="setView"
          />
        </template>
      </MapPane>

      <!-- The point of the pane: a combination worth keeping becomes the
           object the rest of phase 9 already knows how to weigh and map.
           MW-5: this used to be its own form (name field, Make the set,
           Made it · Open <name>) — it is `SaveAsSetControl` now, the same
           control the library pane's Lens uses, so there is one
           implementation rather than two that can drift. -->
      <div class="explore-save" data-testid="explore-save">
        <SaveAsSetControl primary :layers="state.layers" :query="state.query" />
      </div>
    </template>

    <!-- A map beside a page wants a desktop (P6-14). The link that was here
         before this ticket is still the answer on a phone. -->
    <p v-else class="explore-note" data-testid="explore-too-narrow">
      There is not room for a map here.
      <RouterLink to="/">Open the full map</RouterLink>.
    </p>
  </section>
</template>

<script setup lang="ts">
/**
 * Play with every layer we can draw, and keep the combination (P9-12).
 *
 * The "Show on map" tool used to be `href: '/'` — it navigated away to the
 * public map and whatever the reader turned on there was lost to this page.
 * This opens the pane in place instead, lists everything drawable, and turns
 * a selection into a WORKING SET.
 *
 * That last part is the point. P9-0 through P9-11 all assume a set exists;
 * the only ways to get one were the API and a promotion flow. This is the
 * direction where playing with the data produces the set.
 *
 * **Everything starts off.** A picker that pre-selects has already made the
 * choice the reader came to make, and with ~30 layers drawable it would also
 * paint an unreadable map.
 */
import { computed, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import MapPane from '@/components/MapPane.vue'
import LayerBrowser from '@/components/LayerBrowser.vue'
import SaveAsSetControl from '@/components/SaveAsSetControl.vue'
import { useMapPane } from '@/composables/useMapPane'
import { useMapState } from '@/composables/useMapState'
import { mapBrowserLayers, type BrowserLayer, type PublicChannel } from '@/lib/layerBrowser'

const emit = defineEmits<{ close: [] }>()

/**
 * What the reader has switched on, read off the map's own state rather than
 * kept beside it — so the list and the canvas cannot disagree about what is
 * drawn.
 *
 * `state` is assigned a line after the map is built, and is null until then,
 * because `useShowOnMap` evaluates this getter once WHILE it is constructing
 * (its watcher reads the sources to capture their initial values). Touching
 * `map` from in here before that returns would be a temporal-dead-zone throw
 * during setup, which is exactly what it was.
 */
/**
 * The map's own state, driven the way the PUBLIC map drives it — the layer
 * list toggles `state.layers` and the canvas reacts. No `useShowOnMap`.
 *
 * That composable exists to push a *page's* selection into a map, and here
 * the map's selection IS the page's: feeding it back in made a cycle, because
 * its `apply()` rewrites the very arrays the getter reads. Vue caught it as
 * "maximum recursive updates exceeded", and the throw aborted the remaining
 * mount hooks — including the media query's, so the pane decided it was on a
 * phone and never opened. The fix is not a cleverer getter; it is not having
 * a loop.
 */
const state = useMapState()
const pane = useMapPane()

const chosen = computed<string[]>(() => {
  const out = [
    ...state.layers.internal.value,
    ...state.layers.demographic.value,
    ...state.layers.economic.value,
    ...state.layers.housing.value,
    ...state.layers.equity.value,
    ...state.layers.transportation.value,
  ]
  // RU-3: a drawn layer is one row over two views, so what is ON is the
  // row's own answer rather than the `points` array alone — a layer showing
  // its county roll-up is on and is not in `points`.
  for (const [id, row] of Object.entries(state.layers.drawnRows.value)) {
    if (row.on) out.push(id)
  }
  return out
})

/**
 * Everything drawable, as the browser lists it — internal first, because the
 * library's own layers are the reason somebody is on this page rather than on
 * the public map. One builder with the pane's Lens (`mapBrowserLayers`): the
 * two had written out the same two lists separately and were already a
 * dataset apart.
 */
const browserLayers = computed<BrowserLayer[]>(() =>
  mapBrowserLayers(state.layers.internalDefinitions.value, state.layers.pointDefinitions.value),
)

/** The channel each row goes down, by id — read back off the rows the
 *  browser was handed, so a row cannot be listed and unroutable. */
const channelOf = computed(() => {
  const out = new Map<string, string>()
  for (const layer of browserLayers.value) {
    if (layer.channel) out.set(layer.row.id, layer.channel)
  }
  return out
})

/** The map's own toggles — a county layer scores, a drawn layer draws. */
function onToggle(layerId: string): void {
  const channel = channelOf.value.get(layerId)
  if (!channel) return
  if (channel === 'internal') return state.layers.toggle.internal(layerId)
  if (channel === 'drawn') return state.layers.toggle.drawnRow(layerId)
  state.layers.toggle[channel as PublicChannel](layerId)
}

/** RU-3: the Points | By county switch on a drawn layer's row. */
function setView(layerId: string, view: 'points' | 'county'): void {
  state.layers.toggle.drawnRowView(layerId, view)
}

const paneNote = computed(() =>
  chosen.value.length
    ? `${chosen.value.length} of ${browserLayers.value.length} layers on`
    : `${browserLayers.value.length} layers to choose from`,
)

onMounted(() => {
  // Everything OFF. `useMapState` starts on the public map's default — the
  // BLO Livability Index — which is right for `/` and wrong here: a picker
  // that arrives pre-selected has already made the choice the reader opened
  // it to make, and the first thing they would have to do is find and undo it.
  state.layers.demographic.value = []
  state.layers.economic.value = []
  state.layers.housing.value = []
  state.layers.equity.value = []
  state.layers.transportation.value = []
  state.layers.internal.value = []
  state.layers.points.value = []
  if (state.layers.contaminationChoropleth.value) state.layers.toggle.contaminationChoropleth()

  pane.open()
  // The manifest is what turns ids into names and geometries, and the list
  // is the whole feature — so it is loaded whether or not anything is drawn.
  void state.loadInternalLayers()
})

function close(): void {
  pane.close()
  emit('close')
}
</script>

<style scoped>
.explore {
  margin: 12px 0 20px;
}

.explore-pane {
  height: 520px;
}

.explore-pane {
  /* Room for the list and the map side by side at desktop widths. */
  min-height: 520px;
}

/* The browser sits OVER a drawn map, so it is a panel: without a surface of
   its own every row is read through county colours and place names. The
   same cream, border and shadow as the other panels on a map. */
.explore-browser {
  width: min(380px, calc(100% - 20px));
  padding: 10px 12px;
  background: var(--blo-cream, #f6f3ec);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: var(--blo-radius-panel, 8px);
  box-shadow: var(--blo-shadow-panel, 0 2px 10px rgba(17, 17, 17, 0.12));
}

.explore-save {
  margin-top: 10px;
}

.explore-note {
  margin: 4px 0;
  font-size: 13px;
  color: var(--blo-stone);
}
</style>

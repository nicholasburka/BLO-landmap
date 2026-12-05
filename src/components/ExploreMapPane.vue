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
          <SetLayerList v-if="choices.length" :layers="state.layers" :ids="choices" />
        </template>
      </MapPane>

      <!-- The point of the pane: a combination worth keeping becomes the
           object the rest of phase 9 already knows how to weigh and map.
           MW-5: this used to be its own form (name field, Make the set,
           Made it · Open <name>) — it is `SaveAsSetControl` now, the same
           control the library pane's Lens uses, so there is one
           implementation rather than two that can drift. -->
      <div class="explore-save" data-testid="explore-save">
        <SaveAsSetControl :layers="state.layers" :query="state.query" />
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
import SetLayerList from '@/components/SetLayerList.vue'
import SaveAsSetControl from '@/components/SaveAsSetControl.vue'
import { useMapPane } from '@/composables/useMapPane'
import { useMapState } from '@/composables/useMapState'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import {
  DEMOGRAPHIC_LAYERS,
  ECONOMIC_LAYERS,
  HOUSING_LAYERS,
  EQUITY_LAYERS,
  TRANSPORTATION_LAYERS,
} from '@/config/layerConfig'

const emit = defineEmits<{ close: [] }>()

/** The public map's own layers, in the order it lists them. */
const PUBLIC_IDS = [
  ...DEMOGRAPHIC_LAYERS,
  ...ECONOMIC_LAYERS,
  ...HOUSING_LAYERS,
  ...EQUITY_LAYERS,
  ...TRANSPORTATION_LAYERS,
].map(l => l.id)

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

const chosen = computed<string[]>(() => [
  ...state.layers.internal.value,
  ...state.layers.points.value,
  ...state.layers.demographic.value,
  ...state.layers.economic.value,
  ...state.layers.housing.value,
  ...state.layers.equity.value,
  ...state.layers.transportation.value,
])

/** Everything drawable, internal first: the library's own layers are the
 *  reason somebody is on this page rather than on the public map. */
const choices = computed(() => [
  ...state.layers.internalDefinitions.value.map(d => d.id),
  ...state.layers.pointDefinitions.value.map(d => d.id),
  ...PUBLIC_IDS.filter(id => !!LAYER_REGISTRY[id]),
])

const paneNote = computed(() =>
  chosen.value.length
    ? `${chosen.value.length} of ${choices.value.length} layers on`
    : `${choices.value.length} layers to choose from`,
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

.explore-save {
  margin-top: 10px;
}

.explore-note {
  margin: 4px 0;
  font-size: 13px;
  color: var(--blo-stone);
}
</style>

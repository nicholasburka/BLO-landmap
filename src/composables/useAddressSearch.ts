/**
 * "Find an address", over whatever one pane is showing (DW-4).
 *
 * `MapAddressSearch` typed the box and asked the geocoder; it never knew what
 * a hit MEANT, because that is the host's business — P9-11 wrote that
 * business once, inline, inside `WorkingSetWorkspace`. This is the same
 * logic, lifted so any pane can mount the box without copying it: a point in
 * a county (over the pane's own `countiesData`, same point-in-polygon as the
 * CEJST rollup), a fit to fly the canvas there, and — when the host wants it
 * — the GEOID to feed `focusGeoId` so the county gets inspected too.
 *
 * **What changed from the working-set original, deliberately**: the working
 * set's `resolveAddress` read the SET's own layers, including its derived
 * columns and its "counted by county" point rollups — things only a working
 * set has. A composable every pane can mount cannot assume any of that; it
 * reads `state.layers.all` instead, which is "every layer this pane currently
 * has switched on" — the generic analogue, available on every host. A working
 * set's address search therefore shows fewer values than it used to (no
 * composite columns, no point counts); every other pane gains an address
 * search it never had at all.
 */
import { ref, type Ref } from 'vue'
import type { MapLayerState, MapQueryState, MapDataStore } from '@/composables/useMapState'
import type { MapFitRequest } from '@/components/MapCanvas.vue'
import { countyAt } from '@/lib/pointRollup'
import { getCountyByGeoId } from '@/lib/countyLookup'
import { rawLayerValues, type DataMaps } from '@/composables/usePersonalizedScore'
import { LAYER_REGISTRY } from '@/config/layerRegistry'

/** What a resolved hit was — enough for a host to feed `focusGeoId` or frame
 *  the map, without re-deriving either from `center`. */
export interface AddressSearchHit {
  center: [number, number]
  /** Null when the point falls outside every county this pane draws. */
  geoId: string | null
}

/** One layer's reading at the hit, in `MapAddressSearch`'s own shape. */
export interface AddressSearchValue {
  id: string
  name: string
  value: number | null
}

export interface AddressSearchState {
  /** Which layers are on. From `useMapState()`. */
  layers: MapLayerState
  /** What is ranked, filtered and framed. From `useMapState()`. */
  query: MapQueryState
  /** The pane's own county data store. Without one, every hit falls outside
   *  every county — there is nothing to test a point against. */
  data?: MapDataStore
}

/**
 * `useAddressSearch(state)` → the four things `MapAddressSearch` and its
 * host both need: the `resolve` function to hand the box, and the hit it last
 * produced in three read-only refs.
 */
export function useAddressSearch(state: AddressSearchState): {
  resolve: (center: [number, number]) => { geoId: string | null; countyLabel: string; values: AddressSearchValue[] }
  found: Ref<AddressSearchHit | null>
  fit: Ref<MapFitRequest | null>
  clear: () => void
  label: Ref<string>
} {
  const found = ref<AddressSearchHit | null>(null)
  const fit = ref<MapFitRequest | null>(null)
  const label = ref('')

  /** The county lookup is a static file the page has usually already paid
   *  for, and the only place a state abbreviation lives. Not loaded (or not
   *  yet) is fine — the geometry's own NAME property stands in. */
  function lookupCounty(geoId: string): { name: string; stateAbbr: string } | null {
    try {
      return getCountyByGeoId(geoId) ?? null
    } catch {
      return null
    }
  }

  /** A layer id is not a thing to show beside a number. Internal names come
   *  off the manifest the pane already loaded; public ones off the static
   *  registry — the same two-step `WorkingSetWorkspace`'s own `layerName`
   *  used, now read off the pane's state instead of the set's. */
  function layerDisplayName(layerId: string): string {
    const internal = state.layers.internalDefinitions.value.find(def => def.id === layerId)
    if (internal) return internal.name
    return LAYER_REGISTRY[layerId]?.name ?? layerId
  }

  function resolve(center: [number, number]): {
    geoId: string | null
    countyLabel: string
    values: AddressSearchValue[]
  } {
    const [lng, lat] = center
    const counties = state.data?.countiesData.value?.features ?? []
    const geoId = countyAt(lng, lat, counties)

    let countyLabel = ''
    let values: AddressSearchValue[] = []

    if (geoId) {
      // The lookup first: the geometry's properties carry NAME but not
      // reliably a state, and "Shelby" on its own is a county in nine states.
      const known = lookupCounty(geoId)
      const feature = counties.find(f => f.properties?.GEOID === geoId)
      countyLabel = known ? `${known.name}, ${known.stateAbbr}` : String(feature?.properties?.NAME ?? geoId)

      if (state.data) {
        const dataMaps: DataMaps = {
          diversityData: state.data.diversityData,
          lifeExpectancyData: state.data.lifeExpectancyData,
          countyContaminationCounts: state.data.countyContaminationCounts,
          economicData: state.data.economicData,
          housingData: state.data.housingData,
          equityData: state.data.equityData,
          transportationData: state.data.transportationData,
          internalLayerValues: state.layers.internalValues,
          // The polygon the address fell in is a county the map draws, so a
          // layer that counts an absent county as 0 answers 0 here too.
          knownCounties: { value: new Set(counties.map(f => String(f.properties?.GEOID ?? ''))) },
        }
        // What this PANE holds there — every layer it currently has switched
        // on, same as the question a clicked county already answers.
        values = state.layers.all.value.map(layerId => ({
          id: layerId,
          name: layerDisplayName(layerId),
          value: rawLayerValues(layerId, dataMaps)[geoId] ?? null,
        }))
      }
    }

    // The map flies to the point either way — even outside every county, an
    // address search that only moves the map when it recognises the place is
    // not a search, it's a lookup.
    fit.value = { center, zoom: 9, duration: 800 }
    found.value = { center, geoId }
    label.value = countyLabel

    return { geoId, countyLabel, values }
  }

  function clear(): void {
    fit.value = null
    found.value = null
    label.value = ''
  }

  return { resolve, found, fit, clear, label }
}

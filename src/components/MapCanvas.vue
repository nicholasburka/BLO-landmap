<template>
  <div class="map-canvas">
    <div ref="mapContainer" class="map-canvas-gl" data-testid="map-canvas"></div>
    <LoadingIndicator :loaded="layersLoaded" :progress="loadingProgress" />
  </div>
</template>

<script setup lang="ts">
/**
 * The map itself, and nothing else (P6-10).
 *
 * Extracted from `Map.vue`, which was 4,427 lines and owned everything: the
 * map, the Lens, the rails, the walkthrough, saved views, deep links, the
 * prompt. One component could not be mounted twice, so there could only ever
 * be one map in the app — at `/`.
 *
 * This is the part that is the same wherever a map appears: the container, the
 * `mapboxgl.Map`, the counties source, the choropleth and its colours, the
 * hover tooltip, the point overlays, the contamination layers, and the three
 * ways to move it (`zoomToGeoId`, `fitToGeoIds`, `inspectCounty`).
 *
 * What it does **not** do, by design: no Lens, no prompt, no rails, no saved
 * views, no reading or writing the URL, no assumption that it owns the route.
 * It takes the page's state in through two props and reports what happened
 * through two events, so it can be mounted anywhere — the public map's chrome
 * wraps it (`Map.vue`), the chat page opens it in a pane, and a page that
 * wants to show its own filtered rows on a map can open one in place without
 * navigating away and losing its context.
 *
 * Driving it from a host:
 *
 *   const state = useMapState({ layers: ['pct_Black'], only: filteredGeoIds })
 *   <MapCanvas :layers="state.layers" :query="state.query"
 *              :fit="{ geoIds: filteredGeoIds }" @county-click="…" />
 *
 * `layers` and `query` come from `useMapState()` and must be the same objects
 * for the life of the canvas (an inline literal would be a new object every
 * render). Everything a tool or a checkbox changes is written back through
 * them, so the host and the canvas never hold two versions of the truth.
 */
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, type Ref } from "vue";
import mapboxgl, { type Expression } from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import { useRouter } from "vue-router";
import LoadingIndicator from "@/components/LoadingIndicator.vue";
import { useColorCalculation } from "@/composables/useColorCalculation";
import { useMapData } from "@/composables/useMapData";
import { useAuth } from "@/composables/useAuth";
import type { MapLayerState, MapQueryState, MapDataStore } from "@/composables/useMapState";
import {
  ensureContaminationLayer,
  setContaminationVisibility,
  type ContaminationHost,
  type ContaminationLayer,
} from "@/config/layerConfig";
import {
  debugLog,
  MAPBOX_ACCESS_TOKEN,
  MAP_CONFIG,
} from "@/config/constants";
import type { ContaminationData } from "@/types/mapTypes";
import { LAYER_REGISTRY, type LayerDefinition } from "@/config/layerRegistry";
import {
  addCountyOverlayLayers,
  fillAnchor,
  geoIdFilter,
  HOVER_OUTLINE_LAYER,
  INSPECT_HALO_LAYER,
  INSPECT_OUTLINE_LAYER,
  MARKED_CASING_LAYER,
  MARKED_OUTLINE_LAYER,
  selectedWidths,
} from "@/lib/countyOverlays";
import { countyValueOf, noDataPattern, NO_DATA_FILL, NO_DATA_SENTENCE } from "@/lib/noData";
import { recordUrl, rowUrl, type MapFocus } from "@/lib/mapDeepLinks";
import { focusPointByLabel } from "@/lib/focusPointEntity";
import type { EntityRef } from "@/lib/entityRail";
import type { ToolContext } from "@/lib/mapTools";
import {
  colorForRegistryValue,
  fetchInternalLayerFeatures,
  fetchInternalLayerValues,
  isInternalLayerId,
  sharedManifest,
  slugFromLayerId,
  stateRowsByFips,
  type InternalLayerManifestEntry,
  type InternalFeatureLayer,
  type InternalFeatureCollection,
} from "@/lib/internalLayers";
import { stateShapes } from "@/lib/stateGeometry";
import {
  allInCountyLabel,
  countMeasureId,
  isCountMeasure,
  isRollupMeasure,
  rollupNoun,
  rollupTooltipLine,
  GEOID_PROPERTY,
  NO_DATA,
} from "@/lib/rollupMeasures";
import { tagCountyGeoids } from "@/lib/pointRollup";
import {
  addFeatureLayerToMap,
  filterFeatureLayerToCounty,
  removeFeatureLayerFromMap,
  boundsForFeatures,
  boundsOfFeature,
  anchorOfFeature,
  pointMapLayerIds,
  lineMapLayerIds,
  stateMapLayerIds,
  allFeatureMapLayerIds,
  orderFeatureLayers,
  featureSourceId,
  buildFeaturePopup,
} from "@/lib/internalFeatureLayers";

/** Room to leave round a frame: one number, or a side at a time for a host
 *  with a panel over the map. */
export type MapPadding = number | { top: number; right: number; bottom: number; left: number };

/** Where to put the map: a set of counties, a bounding box, or a viewport. */
export interface MapFitRequest {
  /** Frame the union of these counties' polygons. */
  geoIds?: string[];
  /** Frame a box, as `[west, south, east, north]` (a `?fit=bbox:…` link). */
  bbox?: [number, number, number, number];
  /**
   * P7-4: go exactly here — `[lng, lat]` plus `zoom`, which is how a saved map
   * view stores the place somebody chose to look at (`SavedViewState.viewport`).
   *
   * The other two are *derived* frames: the host says which rows matter and the
   * canvas works out the box. A saved viewport is not derived from anything —
   * it is a decision, and a map block in a page has to be able to honour it
   * without holding the mapbox-gl handle itself. Both halves are required
   * together; one on its own is ignored.
   */
  center?: [number, number];
  zoom?: number;
  padding?: MapPadding;
  maxZoom?: number;
  duration?: number;
}

const props = withDefaults(
  defineProps<{
    /** Which layers are on, and how to switch one. From `useMapState()`. */
    layers: MapLayerState;
    /** What is ranked, filtered and framed. From `useMapState()`. */
    query: MapQueryState;
    /** Zoom to this county whenever it changes. */
    focusGeoId?: string | null;
    /**
     * MW-2: one RECORD of a point layer, by its label — fly to it and open
     * its popup, once that layer's features have landed. The library's
     * "Show on map" on a row opens its host's pane with this set, which is
     * what the `?focus=` deep link does for the public map.
     */
    focus?: MapFocus | null;
    /** Frame this whenever it changes. */
    fit?: MapFitRequest | null;
    /** The page's county data store, so one page is one download. */
    data?: MapDataStore;
    /** Show the hover tooltip. The public map turns it off while a rail is
     *  open — the rail already says what the county is. */
    hoverTooltip?: boolean;
    /** Publish `window.__bloMap` for dev tools and the e2e specs. Exactly one
     *  canvas in a page may claim it; the public map does. */
    exposeHandle?: boolean;
    /**
     * DP-A9.5: how far to push Mapbox's own controls out of the way, in CSS
     * pixels from the bottom-right corner they sit in.
     *
     * The county rail is a 320px panel pinned to the right edge, and it was
     * sitting on top of the zoom buttons — measured in the browser at
     * 1473,862, inside the rail's own 1176–1496. A reader with a county open
     * could not zoom, and nothing about the rail suggested that was why.
     *
     * The host decides, because the host knows what else is on the page; the
     * canvas just moves the corner. `0` is exactly the layout mapbox-gl
     * ships with.
     */
    controlInset?: { right?: number; bottom?: number } | null;
    /** Counties to draw a line around, whatever colour they are: a set's
     *  marked places. The host decides whose, and says what the line means. */
    outlined?: readonly string[];
    /** The county the host has selected, drawn with a green outline and halo. */
    selectedGeoId?: string | null;
    /** Open on the whole contiguous US inside this padding, rather than at the
     *  fixed zoom that a map this size may be too small for. */
    home?: MapPadding | null;
  }>(),
  { selectedGeoId: null, home: null, focusGeoId: null, focus: null, fit: null, data: undefined, hoverTooltip: true, exposeHandle: false, controlInset: null, outlined: () => [] },
);

const emit = defineEmits<{
  /** The tool context this canvas can be driven by, once the map exists. */
  (e: "ready", ctx: ToolContext): void;
  /** Someone clicked a county. The canvas does not decide what that means. */
  (e: "county-click", geoId: string): void;
  /** The counties source and the choropleth are on the map — a host adding
   *  its own overlay layers on top of them can go ahead. */
  (e: "counties-ready"): void;
}>();

const mapContainer = ref<HTMLElement | null>(null);
// Cast instead of ref<mapboxgl.Map | null>(): letting Vue compute UnwrapRef
// on the mapbox-gl v3 Map class blows TS's instantiation depth ("Map$1"
// errors). Runtime behavior is identical — it's still a plain deep ref.
const map = ref(null) as Ref<mapboxgl.Map | null>;
const router = useRouter();
const { internalUser } = useAuth();

if (import.meta.env.DEV) {
  watch(
    () => [props.layers, props.query],
    () => {
      console.warn(
        "[MapCanvas] `layers` and `query` changed identity. They must be the " +
          "same objects for the life of the canvas — build them with useMapState().",
      );
    },
  );
}

// The page's data store, or our own when the canvas stands alone. Both county
// files are promise-cached in `useMapData`, so a second store is a second set
// of refs over the same parsed objects — not a second download.
const data = props.data ?? useMapData();
const {
  countiesData,
  diversityData,
  lifeExpectancyData,
  countyContaminationCounts,
  combinedScoresData,
  combinedScoresV2Data,
  economicData,
  housingData,
  equityData,
  transportationData,
  loadCountiesGeoJSON,
  loadCountyData,
} = data;

// The state this canvas draws. Destructured once (see the docblock) and under
// the names the extracted code already used.
const {
  demographic: selectedDemographicLayers,
  economic: selectedEconomicLayers,
  housing: selectedHousingLayers,
  equity: selectedEquityLayers,
  transportation: selectedTransportationLayers,
  internal: selectedInternalLayers,
  points: selectedInternalFeatureLayers,
  contaminationChoropleth: showContaminationChoropleth,
  allContaminationSites: showContaminationLayers,
  diversityChoropleth: showDiversityChoropleth,
  internalDefinitions: internalLayers,
  pointDefinitions: internalFeatureLayers,
  internalValues: internalLayerValues,
  stateValues: internalStateValues,
  pointData: internalFeatureData,
  pointCountyFilters,
  activeEntity,
  noData: noDataGeoIds,
  viewport: mapViewport,
  all: allSelectedLayers,
} = props.layers;

/**
 * One selection list, two fills (Nick, 2026-12-08: *"we should also
 * definitely be able to do shaded state maps"*).
 *
 * A shaded state layer is selected exactly like a county layer — same array,
 * same toggle, same legend — and then drawn on a different polygon. Splitting
 * the array here rather than in the state is what keeps that true: the pane,
 * the headline and `LensLegend` all read `layers.internal` whole, and only the
 * paint cares which geography a layer's numbers are keyed by.
 *
 * It matters for the COUNTY fill too, not just the new one: without the split,
 * switching a state wash on made the county selection length 2, which is
 * neither "one layer, paint its ramp" nor "two layers, paint the composite" —
 * so every county went transparent.
 */
const selectedInternalStateLayers = computed(() =>
  selectedInternalLayers.value.filter((id) =>
    internalLayers.value.some((l) => l.id === id && l.geometry === "state"),
  ),
);
const selectedInternalCountyLayers = computed(() => {
  const states = new Set(selectedInternalStateLayers.value);
  return selectedInternalLayers.value.filter((id) => !states.has(id));
});

/**
 * RU-3: the roll-up measure that is the ONLY thing shaded, if one is.
 *
 * It decides two things, and both of them are about not stealing a click or a
 * tooltip from something else: whether a click on a county means "show me
 * these points here" rather than "inspect this county", and whether the hover
 * tooltip gets the roll-up's own sentence. With a second layer on, the map is
 * a comparison and the county is the subject again.
 */
const soleRollupLayer = computed<LayerDefinition | null>(() => {
  if (showContaminationChoropleth.value) return null;
  const scored = [
    ...selectedDemographicLayers.value,
    ...selectedEconomicLayers.value,
    ...selectedHousingLayers.value,
    ...selectedEquityLayers.value,
    ...selectedTransportationLayers.value,
    ...selectedInternalCountyLayers.value,
  ];
  if (scored.length !== 1) return null;
  const def = internalLayers.value.find((l) => l.id === scored[0]);
  return def && isRollupMeasure(def) ? def : null;
});

/** RU-3: "show them" — switch the row to its points, narrow them to this
 *  county, and frame it. The selection half is the state's; the framing is
 *  ours, because the polygons are. */
const showPointsInCounty = (pointLayerId: string, geoId: string): void => {
  props.layers.showPointsInCounty(pointLayerId, geoId);
  zoomToGeoId(geoId);
};
const {
  demographic: demographicLayers,
  economic: economicLayers,
  housing: housingLayers,
  equity: equityLayers,
  transportation: transportationLayers,
  contamination: contaminationLayers,
} = props.layers.definitions;
const {
  scores: personalizedScores,
  scoring: scoringQuery,
  filters: activeFilters,
  topNGeoIds,
} = props.query;

// Initialize color calculation composable
const {
  preCalculatedColors,
  colorCalculationComplete,
  preCalculateColors,
  getColorForLayer,
} = useColorCalculation(
  diversityData,
  lifeExpectancyData,
  countyContaminationCounts,
  combinedScoresData
);

/** Point-layer click/hover handlers are registered once per layer id. */
const pointHandlersAttached = new Set<string>();
let pointPopup: mapboxgl.Popup | null = null;

// ========== zoomToGeoId — the counties source is the only thing that knows a county's bounds ==========
/** Zoom the map to a county's bounds by GEOID.
 *  `regional: true` caps zoom at 7 and adds extra padding so neighboring counties
 *  remain visible — the right framing for walkthrough mode where county-tight
 *  zoom would just show a single polygon with no comparative context. */
const zoomToGeoId = (geoId: string, opts?: { regional?: boolean }): boolean => {
  if (!countiesData.value?.features || !map.value) return false;
  const feature = countiesData.value.features.find(
    (f: any) => f.properties?.GEOID === geoId
  );
  if (!feature) return false;
  const bounds = new mapboxgl.LngLatBounds();
  // County features are always Polygon/MultiPolygon; the GeoJSON Geometry
  // union includes GeometryCollection (no `coordinates`), hence the cast.
  const geom = feature.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
  const coords = geom.type === 'MultiPolygon'
    ? geom.coordinates.flat(2)
    : geom.coordinates.flat(1);
  coords.forEach((coord: number[]) => bounds.extend(coord as [number, number]));
  const padding = opts?.regional ? 160 : 50;
  const maxZoom = opts?.regional ? 7 : 10;
  map.value.fitBounds(bounds, { padding, maxZoom, duration: 700 });
  return true;
};

/** Resolve county name from GEOID. Tries the data maps first, then falls
 *  back to the polygon GeoJSON's NAME property — which covers ~3220 features
 *  including territories that aren't in diversityData. Last resort is the
 *  raw GEOID string, but we should rarely hit that now. */

// ========== fitToGeoIds — the same union, for a set of counties ==========
// ----- Walkthrough auto-fit (entry) -----

/** Fit map bounds to the union of these counties' polygons. The map already
 *  holds every county polygon (it draws them), so framing a set of counties
 *  is a bounds union and nothing else. Shared by the walkthrough's entry
 *  auto-fit and the `?fit=` deep link (P5-55). */
const fitToGeoIds = (
  geoIds: string[],
  opts: Pick<MapFitRequest, "padding" | "maxZoom" | "duration"> = {},
): boolean => {
  if (!map.value || !countiesData.value || geoIds.length === 0) return false;
  const bounds = new mapboxgl.LngLatBounds();
  let hasAny = false;
  for (const geoId of geoIds) {
    const feature = countiesData.value.features.find(
      (f: any) => f.properties?.GEOID === geoId
    );
    if (!feature) continue;
    // Same Polygon/MultiPolygon-only cast as zoomToGeoId above.
    const geom = feature.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
    const coords = geom.type === "MultiPolygon"
      ? geom.coordinates.flat(2)
      : geom.coordinates.flat(1);
    coords.forEach((coord: number[]) => bounds.extend(coord as [number, number]));
    hasAny = true;
  }
  if (!hasAny) return false;
  map.value.fitBounds(bounds, {
    padding: opts.padding ?? 100,
    maxZoom: opts.maxZoom ?? 9,
    duration: opts.duration ?? 1000,
  });
  return true;
};

// ========== choropleth visibility ==========
const updateChoroplethVisibility = () => {
  if (!map.value) return;
  // P9-1b: a repaint is a REQUEST TO REFLECT STATE, and it can arrive before
  // the style has settled or before the county files have landed — on the
  // public map, and on every embedded pane. `setLayoutProperty` throws in both
  // cases ("Style is not done loading"; "The layer … does not exist"), and
  // because repaint runs inside a watcher that throw took the watcher with it.
  // In a working set's pane that was the watcher applying the set's own
  // layers, so its points and lines never drew.
  //
  // Doing nothing now is correct: `addCountyChoroplethLayer` calls this again
  // once the layer is on, so the state that was dropped is applied then.
  if (!map.value.isStyleLoaded() || !map.value.getLayer("county-choropleth")) return;

  debugLog("Updating choropleth visibility:", {
    showContaminationChoropleth: showContaminationChoropleth.value,
    showDiversityChoropleth: showDiversityChoropleth.value,
  });

  /**
   * MW-4: is anything SCORED actually selected?
   *
   * `showDiversityChoropleth` used to be enough on its own, and it starts
   * true because the public map starts on the index. A pane that empties the
   * selection without touching that flag therefore drew a county layer with
   * no layer in it — every polygon painted at the neutral end of the
   * gradient, which reads as a grey wash over the points the reader asked
   * for, with no legend to explain it. (The explore pane got exactly that.)
   *
   * So the flag now means "the reader wants a choropleth" and this means
   * "there is one to draw", and both have to hold. Nothing changes for the
   * public map, whose own toggles already keep the flag in step with the
   * selection — this is about the panes that set the selection directly.
   */
  const hasScoredSelection =
    selectedDemographicLayers.value.length > 0 ||
    selectedEconomicLayers.value.length > 0 ||
    selectedHousingLayers.value.length > 0 ||
    selectedEquityLayers.value.length > 0 ||
    selectedTransportationLayers.value.length > 0 ||
    // The COUNTY-shaped library layers only: a shaded state layer draws on
    // its own fill, and a county choropleth with nothing county-shaped in it
    // is the grey wash MW-4 exists to stop.
    selectedInternalCountyLayers.value.length > 0;

  const visibility =
    showContaminationChoropleth.value || (showDiversityChoropleth.value && hasScoredSelection)
      ? "visible"
      : "none";

  map.value.setLayoutProperty("county-choropleth", "visibility", visibility);
  updateNoData();

  if (visibility === "visible") {
    updateChoroplethColors();
  }
};


// ========== county data load + waitForStyle ==========
/** P5-74: the startup overlay reports the county dataset and nothing else —
 *  the contamination GeoJSONs used to be counted here and fetched up front
 *  (24 MB for every visitor, whether or not they ever switched one on); they
 *  are now loaded on demand and are no part of startup.
 *
 *  P5-87/P5-90: it counts FILES, not steps. Startup is two fetches — the
 *  prebuilt county data file and the polygons — issued together, each ticking
 *  the bar as it lands. */
const COUNTY_DATA_FILES = 2;
const layersLoaded = ref(false);
const loadedFilesCount = ref(0);
const loadingProgress = computed(() =>
  Math.round((loadedFilesCount.value / COUNTY_DATA_FILES) * 100)
);

/** P5-87: start both county files at once and hand back a promise that says
 *  whether the choropleth can paint. Nothing awaits this before the map is
 *  constructed — the Mapbox style and tiles go out in the same tick — and a
 *  failure leaves the basemap usable instead of an empty page. */
const startCountyDataLoad = (): Promise<boolean> => {
  const counted = <T,>(request: Promise<T>): Promise<T> =>
    request.then((value) => {
      loadedFilesCount.value++;
      return value;
    });

  const geometry = counted(loadCountiesGeoJSON());
  // Colours need the data file only, so they are computed the moment it lands
  // rather than after the (larger) geometry has also arrived.
  const data = counted(loadCountyData()).then(() => preCalculateColors());

  return Promise.all([geometry, data])
    .then(() => true)
    .catch((error) => {
      console.error("Error loading counties data:", error);
      return false;
    });
};

/** Resolve once the style can take sources and layers. `isStyleLoaded()` is
 *  briefly false whenever layers are being added (e.g. right after the map's
 *  own `load` work), and `once('load')` would never fire again — so poll.
 *  False means the map went away or never settled. */
const waitForStyle = async (timeoutMs = 15_000): Promise<boolean> => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  // The county work keeps the style busy for as long as it takes — 25 s on a
  // loaded laptop — and the page already says "Loading counties…" for that.
  // A layer asked for during it must wait for it, not time out against it;
  // the clock below only starts once the counties are on.
  const ceiling = Date.now() + COUNTY_WAIT_CEILING_MS;
  while (map.value && !layersLoaded.value && Date.now() < ceiling) await sleep();
  const deadline = Date.now() + timeoutMs;
  while (map.value && !map.value.isStyleLoaded() && Date.now() < deadline) await sleep();
  return !!map.value && map.value.isStyleLoaded();
};
/** How long a layer request will wait for the counties before giving up. */
const COUNTY_WAIT_CEILING_MS = 120_000;

// ========== contamination layers, loaded on demand (P5-74) ==========
//
// Nothing contamination-related is fetched at startup. A layer's GeoJSON is
// fetched the first time it is switched on — by its checkbox, a `?layers=`
// deep link, a saved view, or the chat's show_layer tool — and once it is on
// the map it stays there. `layer.status` is what the checkbox row renders
// ("Loading…", "Could not load — try again"); `contaminationLoads` de-dupes
// callers that ask for the same layer while a fetch is already in flight.

const contaminationLoads = new Map<string, Promise<boolean>>();

/** The download starts immediately; the add waits for the style. That order
 *  is why a deep link can turn a layer on before the map has finished its own
 *  `load` work without dropping the request. */
const contaminationHost: ContaminationHost = {
  map: async () => ((await waitForStyle()) ? map.value : null),
  fetchGeoJson: async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  },
};

/** Switch one contamination layer on, fetching its GeoJSON if this is the
 *  first time. A failed fetch leaves the checkbox off, so the row's "try
 *  again" is the only way back in. */
const showContaminationLayer = async (layer: ContaminationLayer): Promise<boolean> => {
  layer.visible = true;
  const loaded = await ensureContaminationLayer(layer, contaminationHost, contaminationLoads);
  if (!loaded) {
    layer.visible = false;
    return false;
  }
  // The user may have switched it back off (or left) while it was in flight.
  if (!layer.visible || !map.value) return false;
  setContaminationVisibility(map.value, layer.id, true);
  return true;
};

const hideContaminationLayer = (layer: ContaminationLayer): void => {
  layer.visible = false;
  if (map.value) setContaminationVisibility(map.value, layer.id, false);
};


// ========== the counties source, the choropleth, the diversity layer ==========
const addDiversityLayer = async (map: mapboxgl.Map) => {
  try {
    // The "counties" source is added by the load handler once both county
    // files are in; this only ever runs after that.
    if (!map.getSource("counties")) {
      console.warn(
        "Counties source not found. Make sure it's added before calling this function."
      );
      return;
    }

    map.addLayer({
      id: "diversity-layer",
      type: "fill",
      source: "counties",
      paint: {
        "fill-color": ["rgba", 0, 0, 0, 0],
        "fill-opacity": 0.7,
      },
      layout: {
        visibility: "none",
      },
    }, fillAnchor(map));

    debugLog("Added diversity layer");
  } catch (error) {
    console.error("Error adding diversity layer:", error);
  }
};

const addCountyChoroplethLayer = () => {
  debugLog("Adding county choropleth layer...");
  if (!map.value || !map.value.isStyleLoaded() || !countiesData.value) {
    debugLog("Map style not yet loaded or counties data not ready, waiting...");
    return;
  }

  if (!map.value.getSource("counties")) {
    debugLog("Adding counties source...");
    debugLog(
      "Sample counties:",
      countiesData.value.features
        .slice(0, 5)
        .map((f) => ({ id: f.properties.GEOID, properties: f.properties }))
    );
    map.value.addSource("counties", {
      type: "geojson",
      data: countiesData.value,
    });
  }

  if (!map.value.getLayer("county-choropleth")) {
    debugLog("Adding county choropleth layer...");
    map.value.addLayer({
      id: "county-choropleth",
      type: "fill",
      source: "counties",
      paint: {
        "fill-color": ["rgba", 0, 0, 0, 0],
        "fill-opacity": 0.7,
      },
      layout: {
        visibility: "none", // Set initial visibility to none
      },
    }, fillAnchor(map.value));
  }

  if (!map.value.getLayer(NO_DATA_LAYER)) {
    if (!map.value.hasImage(NO_DATA_LAYER)) {
      map.value.addImage(NO_DATA_LAYER, noDataPattern(), { pixelRatio: 2 });
    }
    map.value.addLayer({
      id: NO_DATA_LAYER,
      type: "fill",
      source: "counties",
      paint: { "fill-pattern": NO_DATA_LAYER },
      filter: geoIdFilter([]) as mapboxgl.FilterSpecification,
    }, fillAnchor(map.value));
  }

  debugLog(
    "County choropleth layer added/updated:",
    map.value.getLayer("county-choropleth")
  );

  // P9-1b: the layer is added hidden, and any repaint that arrived while it
  // did not exist was dropped on purpose. This is where that state is applied,
  // so "do nothing now" is only ever "be correct a moment later" — the
  // colours too: a pane whose values landed before the style (Census of
  // Agriculture, 2026-12-08) showed the layer selected, loaded and invisible.
  updateChoroplethVisibility();
  updateChoroplethColors();
  // Same reason, for the fill that has to be inserted UNDER this one: every
  // `syncStateChoropleth` that arrived before `county-choropleth` existed did
  // nothing on purpose, so this is where that state is applied.
  void syncStateChoropleth();
};

/** The checkbox on a contamination row. No longer waits for the map: the
 *  fetch can start before the style settles, and `waitForStyle` holds the
 *  add until it has. */

// ========== the contamination checkboxes ==========
const toggleContaminationLayer = async (layerId: string): Promise<void> => {
  const layer = contaminationLayers.find((l) => l.id === layerId);
  if (!layer) {
    console.warn(`Layer ${layerId} not found`);
    return;
  }
  if (layer.visible) hideContaminationLayer(layer);
  else await showContaminationLayer(layer);
  afterContaminationChange();
};

/** The row's "Could not load — try again" (P5-74). The layer is off after a
 *  failure, so this is simply the on path once more, minus the stale error. */
const retryContaminationLayer = async (layerId: string): Promise<void> => {
  const layer = contaminationLayers.find((l) => l.id === layerId);
  if (!layer || layer.status === "loading") return;
  layer.status = undefined;
  await showContaminationLayer(layer);
  afterContaminationChange();
};

const toggleContaminationLayers = async (): Promise<void> => {
  const turnOn = !showContaminationLayers.value;
  showContaminationLayers.value = turnOn;
  debugLog(`Toggling all layers to ${turnOn ? "visible" : "none"}`);
  if (turnOn) await Promise.all(contaminationLayers.map(showContaminationLayer));
  else contaminationLayers.forEach(hideContaminationLayer);
  afterContaminationChange();
};

/** Put one contamination site layer on or off by id — what a saved view's
 *  restore asks for (P5-78). Returns whether it ended up on. */
const setContaminationLayer = async (layerId: string, on: boolean): Promise<boolean> => {
  const layer = contaminationLayers.find((l) => l.id === layerId);
  if (!layer) return false;
  let nowOn = false;
  if (on) nowOn = await showContaminationLayer(layer);
  else hideContaminationLayer(layer);
  afterContaminationChange();
  return nowOn;
};

/** Re-sync the "All Individual Sites" checkbox and, when the county-level
 *  comparison is on, its colors. Every contamination change ends here. */
const afterContaminationChange = () => {
  updateShowAllCheckbox();
  if (showContaminationChoropleth.value) updateChoroplethColors();
};

// Add this new function to synchronize the "Show All" checkbox state
const updateShowAllCheckbox = () => {
  showContaminationLayers.value =
    contaminationLayers.length > 0 && contaminationLayers.every((l) => l.visible);
};

// ========== areas with no data ==========
/** A hatch over a grey county fill, under the same labels. The fill is the
 *  one every county has, so hover and click are unchanged. */
const NO_DATA_LAYER = "county-no-data";

const updateNoData = (): void => {
  if (!map.value?.getLayer(NO_DATA_LAYER)) return;
  const drawn = map.value.getLayer("county-choropleth")
    && map.value.getLayoutProperty("county-choropleth", "visibility") === "visible";
  const ids = drawn ? [...noDataGeoIds.value] : [];
  map.value.setFilter(NO_DATA_LAYER, geoIdFilter(ids) as mapboxgl.FilterSpecification);
  // Outside a top-N or a chosen subset it recedes with everything else there.
  const topN = [...topNGeoIds.value];
  map.value.setPaintProperty(NO_DATA_LAYER, "fill-opacity",
    topN.length ? ["case", geoIdFilter(topN), 1, dimAlpha()] : 1);
};

/** How far a county outside the answer recedes. A top-N is read against the
 *  rest, so the rest stays readable. A subset somebody chose IS the map, and
 *  the rest is only where it sits. */
const dimAlpha = (): number => (props.query.only.value ? 0.1 : 0.35);

// ========== colours ==========
const updateChoroplethColors = () => {
  debugLog("Updating choropleth colors:", {
    selectedLayers: selectedDemographicLayers.value,
    colorCalculationComplete: colorCalculationComplete.value,
    preCalculatedColorsCount: Object.keys(preCalculatedColors.value).length,
  });

  if (
    !map.value ||
    !map.value.getLayer("county-choropleth") ||
    !colorCalculationComplete.value
  ) {
    debugLog("Early return due to:", {
      mapExists: !!map.value,
      layerExists: map.value?.getLayer("county-choropleth"),
      colorCalculationComplete: colorCalculationComplete.value,
    });
    return;
  }

  let expression: Expression = ["rgba", 0, 0, 0, 0]; // Default transparent

  if (
    selectedDemographicLayers.value.length > 0 ||
    selectedEconomicLayers.value.length > 0 ||
    selectedHousingLayers.value.length > 0 ||
    selectedEquityLayers.value.length > 0 ||
    selectedTransportationLayers.value.length > 0 ||
    selectedInternalCountyLayers.value.length > 0 ||
    showContaminationChoropleth.value
  ) {
    // Check if we should use multi-layer combined scoring
    const useMultiLayerScoring = allSelectedLayers.value.length >= 2;

    // Phase 4c: dim non-top-N counties when a limit is active. Top-N stays
    // fully saturated; everyone else's alpha is reduced so the answer the
    // user asked for ("top 5") is visually prominent on the map.
    const topN = topNGeoIds.value;
    const dimActive = topN.size > 0;
    const DIM_ALPHA = dimAlpha();
    const blank = noDataGeoIds.value;
    // Every polygon, not every row of one file: Connecticut's counties are in
    // the life expectancy, site count and progress files and not in the
    // population one, so those three were never drawn there.
    const drawn = new Set((countiesData.value?.features ?? []).map((f) => f.properties.GEOID as string));

    expression = [
      "match",
      ["get", "GEOID"],
      ...[...drawn].flatMap(
        (geoID) => {
          const colors = preCalculatedColors.value[geoID];
          let finalColor: [number, number, number, number] = [0, 0, 0, 0];

          if (blank.has(geoID)) {
            finalColor = NO_DATA_FILL;
          } else if (useMultiLayerScoring) {
            // Multi-layer: use dynamic scoring engine
            const countyScore = personalizedScores.value.get(geoID);
            if (countyScore?.filteredOut) {
              // Filtered out by threshold: muted grey, keeps geographic context
              finalColor = [200, 200, 200, 0.4];
            } else {
              finalColor = getColorForDynamicScore(countyScore?.score ?? null);
            }
          } else if (selectedDemographicLayers.value.length === 1) {
            // Single demographic layer selected
            const layer = selectedDemographicLayers.value[0];
            switch (layer) {
              case "diversity_index":
                if (colors) finalColor = colors.diversityColor;
                break;
              case "pct_Black":
                if (colors) finalColor = colors.blackPctColor;
                break;
              case "life_expectancy":
                if (colors) finalColor = colors.lifeExpectancyColor;
                break;
              case "combined_scores":
                if (colors) finalColor = colors.combinedScoreColor;
                break;
              case "combined_scores_v2":
                // Get BLO v2.0 score and convert to color
                finalColor = getColorForBLOV2(geoID);
                break;
            }
          } else if (selectedEconomicLayers.value.length === 1) {
            finalColor = getColorForEconomicLayer(geoID, selectedEconomicLayers.value[0]);
          } else if (selectedHousingLayers.value.length === 1) {
            finalColor = getColorForHousingLayer(geoID, selectedHousingLayers.value[0]);
          } else if (selectedEquityLayers.value.length === 1) {
            finalColor = getColorForEquityLayer(geoID, selectedEquityLayers.value[0]);
          } else if (selectedTransportationLayers.value.length === 1) {
            finalColor = getColorForTransportationLayer(geoID, selectedTransportationLayers.value[0]);
          } else if (selectedInternalCountyLayers.value.length === 1) {
            finalColor = getColorForInternalLayer(geoID, selectedInternalCountyLayers.value[0]);
          } else if (showContaminationChoropleth.value && allSelectedLayers.value.length === 1) {
            // Single contamination layer selected
            if (colors) finalColor = colors.contaminationColor;
          }

          // Phase 4c: dim non-top-N counties (preserves filtered-out greying).
          // Filtered-out counties keep their muted-grey 0.4 alpha; passing-but-not-top-N
          // gets multiplied down to DIM_ALPHA.
          if (dimActive && !topN.has(geoID)) {
            const isFilteredOut = useMultiLayerScoring &&
              personalizedScores.value.get(geoID)?.filteredOut;
            if (!isFilteredOut) {
              finalColor = [finalColor[0], finalColor[1], finalColor[2], finalColor[3] * DIM_ALPHA];
            }
          }

          return [geoID, ["rgba", ...finalColor]];
        }
      ),
      ["rgba", 0, 0, 0, 0],
    ];
  }

  map.value.setPaintProperty("county-choropleth", "fill-color", expression);
  updateNoData();
};

const getColorForBLOV2 = (geoID: string): [number, number, number, number] => {
  const score = combinedScoresV2Data.value[geoID];
  if (!score || score.blo_score_v2 == null) return [0, 0, 0, 0];

  // Actual data range: 1.15 - 3.28 (out of 5)
  // Normalize to actual min/max for better visual contrast
  const MIN_SCORE = 1.15;
  const MAX_SCORE = 3.28;

  const normalized = Math.max(0, Math.min(1, (score.blo_score_v2 - MIN_SCORE) / (MAX_SCORE - MIN_SCORE)));

  // Apply slight curve to emphasize extremes
  const curved = Math.pow(normalized, 0.9);

  // Dramatic color gradient: Bright yellow -> Deep emerald green
  // Low scores: Bright yellow (255, 245, 100)
  // High scores: Deep emerald green (0, 100, 0)
  const r = Math.round(255 - (255 - 0) * curved);
  const g = Math.round(245 - (245 - 100) * curved);
  const b = Math.round(100 - (100 - 0) * curved);

  return [r, g, b, 0.9];
};

// Color calculation for dynamic personalized scores (0-100 range)
const getColorForDynamicScore = (score: number | null): [number, number, number, number] => {
  if (score === null) return [0, 0, 0, 0];

  // Score is 0-100, normalize to 0-1
  const normalized = Math.max(0, Math.min(1, score / 100));
  const curved = Math.pow(normalized, 0.9);

  // BLO gradient: Bright yellow (255, 245, 100) -> Deep emerald green (0, 100, 0)
  const r = Math.round(255 - (255 - 0) * curved);
  const g = Math.round(245 - (245 - 100) * curved);
  const b = Math.round(100 - (100 - 0) * curved);

  return [r, g, b, 0.9];
};

// Color calculation for economic layers
const getColorForEconomicLayer = (
  geoID: string,
  layerId: string
): [number, number, number, number] => {
  const data = economicData.value[geoID];
  if (!data) return [0, 0, 0, 0];

  let value: number | null = null;
  let min = 0;
  let max = 1;

  if (layerId === "avg_weekly_wage") {
    value = data.avg_weekly_wage;
    if (value == null) {
      return [0, 0, 0, 0];
    }
    min = 601;
    max = 4514;
    // Light yellow/green (low) to Deep emerald green (high) - similar to BLO gradient
    const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));
    const curved = Math.pow(normalized, 0.9);

    // Gradient: Light yellow-green (200, 220, 100) -> Deep emerald green (0, 100, 0)
    const r = Math.round(200 - (200 - 0) * curved);
    const g = Math.round(220 - (220 - 100) * curved);
    const b = Math.round(100 - (100 - 0) * curved);

    return [r, g, b, 0.85];
  } else if (layerId === "median_income_by_race") {
    value = data.median_income_black ?? null;
    // Treat 0 as missing data
    if (value == null || value === 0) return [0, 0, 0, 0];
    min = 0;
    max = 250001;

    // Dramatic gradient with varying opacity
    const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));

    // Apply power curve to emphasize differences
    const curved = Math.pow(normalized, 0.8);

    // Color gradient: Light cyan (low) -> Deep royal blue (high)
    // Low income: Light cyan (100, 200, 255)
    // High income: Deep royal blue (0, 50, 150)
    const r = Math.round(100 - (100 - 0) * curved);
    const g = Math.round(200 - (200 - 50) * curved);
    const b = Math.round(255 - (255 - 150) * curved);

    // Opacity increases with income (0.3 to 0.95)
    const alpha = 0.3 + (curved * 0.65);

    return [r, g, b, alpha];
  }

  return [0, 0, 0, 0];
};

// Color calculation for housing layers
const getColorForHousingLayer = (
  geoID: string,
  layerId: string
): [number, number, number, number] => {
  const data = housingData.value[geoID];
  if (!data) return [0, 0, 0, 0];

  let value: number | null = null;
  let min = 0;
  let max = 1;

  if (layerId === "median_home_value") {
    value = data.median_home_value ?? null;
    // Treat 0 as missing data
    if (value == null || value === 0) return [0, 0, 0, 0];
    min = 0;
    max = 1535200;
    // Green (low/affordable) to Red (high/expensive)
    const normalized = (value - min) / (max - min);
    const curved = Math.pow(normalized, 0.8);
    const r = Math.round(curved * 220);
    const g = Math.round((1 - curved) * 200);
    return [r, g, 0, 0.85];
  } else if (layerId === "median_property_tax") {
    value = data.median_property_tax ?? null;
    if (value == null) return [0, 0, 0, 0];
    min = 0;
    max = 10001;
    // Green (low/affordable) to Red (high/expensive)
    const normalized = (value - min) / (max - min);
    const curved = Math.pow(normalized, 0.8);
    const r = Math.round(curved * 220);
    const g = Math.round((1 - curved) * 200);
    return [r, g, 0, 0.85];
  } else if (layerId === "homeownership_by_race") {
    value = data.homeownership_rate_black ?? null;
    // Treat 0 and null as missing data
    if (value == null || value === 0) return [0, 0, 0, 0];
    min = 0;
    max = 100;
    // Green (high/good) to Red (low/bad) - higher homeownership is better
    const normalized = (value - min) / (max - min);
    const curved = Math.pow(normalized, 0.8);
    const r = Math.round((1 - curved) * 220);
    const g = Math.round(curved * 200);
    return [r, g, 0, 0.85];
  }

  return [0, 0, 0, 0];
};

// Color calculation for equity layers
const getColorForEquityLayer = (
  geoID: string,
  layerId: string
): [number, number, number, number] => {
  const data = equityData.value[geoID];
  if (!data) return [0, 0, 0, 0];

  let value: number | null = null;
  let min = 0;
  let max = 1;

  if (layerId === "poverty_by_race") {
    value = data.poverty_rate_black ?? null;
    // Treat 0 as missing data
    if (value == null || value === 0) return [0, 0, 0, 0];
    min = 0;
    max = 100;
    // Green (low/good) to Red (high/bad)
    const normalized = (value - min) / (max - min);
    const curved = Math.pow(normalized, 0.8);
    const r = Math.round(curved * 220);
    const g = Math.round((1 - curved) * 200);
    return [r, g, 0, 0.85];
  } else if (layerId === "black_progress_index") {
    value = data.black_progress_index ?? null;
    if (value == null) return [0, 0, 0, 0];
    min = 0;
    max = 100;
    // Green (high/good) to Red (low/bad) - inverted from poverty
    const normalized = (value - min) / (max - min);
    const curved = Math.pow(normalized, 0.8);
    const r = Math.round((1 - curved) * 220);
    const g = Math.round(curved * 200);
    return [r, g, 0, 0.85];
  }

  return [0, 0, 0, 0];
};

/** P5-18: generic color for a runtime-registered internal layer — range +
 *  direction come from the registry definition (data-derived range once
 *  values load), so no per-layer code exists in the bundle. */
const getColorForInternalLayer = (
  geoID: string,
  layerId: string
): [number, number, number, number] => {
  const def = LAYER_REGISTRY[layerId];
  if (!def) return [0, 0, 0, 0];
  const values = internalLayerValues.value[layerId];
  const value = countyValueOf(layerId, values?.[geoID], !!values, geoID);
  return colorForRegistryValue(def, typeof value === "number" ? value : null);
};

// ========== the state choropleth (Nick, 2026-12-08) ==========
/**
 * *"We should also definitely be able to do shaded state maps."*
 *
 * A second fill, on the state polygons `stateGeometry` dissolves from the
 * county file this canvas has already downloaded. Deliberately NOT a variant
 * of the county fill: the two sources have different features, so one layer
 * could not carry both, and deliberately not a variant of the popup-only
 * state overlay either — that one is per-layer (its source IS the layer's
 * rows) where this one is a shared shape source every shaded state layer is
 * painted onto in turn.
 *
 * It sits UNDER the county fill, which is the one piece of stacking that
 * matters: a state is a quarter of a continent, so a reader who has both on
 * is reading the counties against the state as context. Mapbox appends unless
 * told otherwise, so the `beforeId` is load-bearing.
 */
const STATE_SHAPE_SOURCE = "state-shapes";
const STATE_CHOROPLETH_LAYER = "state-choropleth";
/** Flatter than the county fill's 0.7: a state's wash is read THROUGH, and
 *  the counties and the basemap labels under it have to survive. */
const STATE_CHOROPLETH_OPACITY = 0.62;
/** What hover lifts it to. Small on purpose, unlike the popup-only wash's
 *  0.18 → 0.38: on a choropleth the colour IS the value, so the cue has to
 *  say "this one is under the pointer" without restating the number. */
const STATE_CHOROPLETH_HOVER_OPACITY = 0.78;
const TRANSPARENT: Expression = ["rgba", 0, 0, 0, 0];

/** Can this canvas touch a named layer right now? `setLayoutProperty` and
 *  `setPaintProperty` both throw on an unloaded style or an absent layer
 *  (P9-1b), and both are reached from a watcher. */
const canPaint = (layerId: string): boolean =>
  !!map.value && map.value.isStyleLoaded() && !!map.value.getLayer(layerId);

/**
 * Put the state fill on the style, dissolving the outlines the first time.
 *
 * Idempotent and re-entrant: the dissolve is one shared promise, and the
 * source/layer checks are re-made after the await, so two repaints racing the
 * first toggle add one layer between them. Returns false — doing nothing —
 * whenever the county fill is not up yet, because that is both the polygons'
 * own source and the layer this one has to be inserted under.
 */
const ensureStateChoropleth = async (): Promise<boolean> => {
  // Presence, not `canPaint`: Mapbox's `isStyleLoaded()` reads false while
  // any source settles — the counties on first paint, then the state shapes
  // this very function adds — and a sync that waited for it was the one that
  // never came back: a deep link's values arrived during the first, the
  // counties-ready sync painted an empty fill, and the retry found the style
  // "not loaded" again (2026-12-08). What the state fill needs is the county
  // fill to sit under; the counties-ready path syncs again once it exists.
  const present = (): boolean => !!map.value && !!map.value.getLayer(STATE_CHOROPLETH_LAYER);
  if (present()) return true;
  if (!map.value?.getLayer("county-choropleth")) return false;
  let shapes;
  try {
    shapes = await stateShapes();
  } catch (error) {
    console.warn("[layers] state outlines unavailable; no state layer drawn:", error);
    return false;
  }
  // The style can have reloaded, or the canvas gone away, while that ran.
  if (present()) return true;
  if (!map.value?.getLayer("county-choropleth")) return false;
  if (!map.value!.getSource(STATE_SHAPE_SOURCE)) {
    // `generateId` for the reason the popup-only state overlay needs it: it
    // is what gives each polygon the id `feature-state` keys on, which is how
    // the hovered state lifts in the paint with no re-render. The dissolved
    // collection carries no id of its own.
    map.value!.addSource(STATE_SHAPE_SOURCE, { type: "geojson", data: shapes, generateId: true });
  }
  map.value!.addLayer(
    {
      id: STATE_CHOROPLETH_LAYER,
      type: "fill",
      source: STATE_SHAPE_SOURCE,
      paint: {
        "fill-color": TRANSPARENT,
        "fill-opacity": [
          "case",
          ["boolean", ["feature-state", "hover"], false],
          STATE_CHOROPLETH_HOVER_OPACITY,
          STATE_CHOROPLETH_OPACITY,
        ],
        // Off for the same reason the popup-only state overlay turns it off:
        // the washes are edge-to-edge, and Mapbox's fill antialiasing draws a
        // line on every polygon edge, which reads as a seam along every
        // shared state line.
        "fill-antialias": false,
      },
      layout: { visibility: "none" },
    },
    "county-choropleth",
  );
  return true;
};

/**
 * Paint the selected state layer, through the same ramp a county layer uses.
 *
 * `colorForRegistryValue` and nothing of its own: the log ramp for counts and
 * currency, the 0.8 curve, the direction — a state layer and a county layer
 * of the same `dataType` have to read as the same scale, or the two cannot be
 * compared on one map. A state with no value paints transparent, which is what
 * "blank is not zero" looks like on the map.
 */
const updateStateChoroplethColors = (): void => {
  // Not `canPaint`: this runs right after `ensureStateChoropleth` put the
  // layer on the style, and Mapbox's `isStyleLoaded()` reads false from then
  // until the next render — a paint skipped here is never retried, because
  // the values that would have triggered a repaint already arrived. The
  // layer's presence is the only gate `setPaintProperty` needs; 894129d made
  // the county fill the same way. (Seen on the first shaded state layer of a
  // session, 2026-12-08: layer visible, opacity 0.62, fill transparent.)
  if (!map.value?.getLayer(STATE_CHOROPLETH_LAYER)) return;
  const layerId = selectedInternalStateLayers.value[0];
  const def = layerId ? LAYER_REGISTRY[layerId] : undefined;
  const values = layerId ? internalStateValues.value[layerId] : undefined;
  const cases = Object.entries(values ?? {}).flatMap(([fips, value]) =>
    def ? [fips, ["rgba", ...colorForRegistryValue(def, value)]] : [],
  );
  // A `match` with no cases is not a valid expression, so an empty layer
  // paints the flat transparent the fill was added with.
  const expression: Expression = cases.length
    ? (["match", ["get", "_state"], ...cases, TRANSPARENT] as Expression)
    : TRANSPARENT;
  map.value!.setPaintProperty(STATE_CHOROPLETH_LAYER, "fill-color", expression);
};

/**
 * Reflect the state selection on the style — the state fill's counterpart to
 * `updateChoroplethVisibility`, and called from the same repaint hook.
 *
 * Nothing is added until a shaded state layer is actually on: a reader who
 * never opens one pays neither the dissolve nor a layer on the style. Only
 * the first selected one is drawn, because fifty translucent polygons on top
 * of fifty more is not a readable map and the legend can only read one ramp.
 *
 * Three things in step, so the fill cannot be half-switched: whether it is
 * visible, what colour each state is, and whose rows its popup reads
 * (2026-12-08).
 */
const syncStateChoropleth = async (): Promise<void> => {
  if (!map.value) return;
  if (selectedInternalStateLayers.value.length === 0) {
    if (map.value.getLayer(STATE_CHOROPLETH_LAYER)) {
      map.value.setLayoutProperty(STATE_CHOROPLETH_LAYER, "visibility", "none");
    }
    detachStateChoroplethHandlers();
    return;
  }
  if (!(await ensureStateChoropleth())) return;
  // Still selected? The reader may have switched it off while the dissolve ran.
  if (selectedInternalStateLayers.value.length === 0) return;
  map.value.setLayoutProperty(STATE_CHOROPLETH_LAYER, "visibility", "visible");
  updateStateChoroplethColors();
  await syncStateChoroplethPopup();
};

// ========== the shaded state fill's popup (2026-12-08) ==========
/**
 * The shaded state layer the shared fill is currently answering for: which
 * layer it is, the four fields its popup is built from, and its rows by FIPS.
 *
 * One object rather than three, because the three must never be half-switched:
 * the fill is shared by whichever shaded state layer is selected first, so a
 * selection change replaces all of it at once or a reader gets layer A's
 * prose under layer B's shade. Null is the whole of "no popup": the handlers
 * are detached, and they also read it, so one that is still in flight when it
 * goes null does nothing.
 */
let stateChoroplethPopup: {
  layerId: string;
  layer: PopupLayer;
  rows: Map<string, Record<string, string>>;
} | null = null;
/** The live listeners, held so they can be taken off again — `map.off` needs
 *  the same function reference `map.on` was given. */
let stateChoroplethHandlers: {
  click: (e: mapboxgl.MapLayerMouseEvent) => void;
  mousemove: (e: mapboxgl.MapLayerMouseEvent) => void;
  mouseleave: () => void;
  clearHover: () => void;
} | null = null;

/**
 * Hover highlight + click popup on the shared state fill.
 *
 * fa50739 made a state layer with a `valueKey` a choropleth and, in doing so,
 * took away the popup the popup-only state layer (P7-9) gives — while the
 * block went on declaring `popupFields`/`detailFields` and the manifest went
 * on publishing them. Nick wants both, and both is what a state map is: the
 * shade answers "how much", the popup answers "what are the rules here".
 *
 * `attachStateHandlers`' three decisions hold here for the same reasons — the
 * popup opens where you clicked (a state has no position), hover is the only
 * cue a 300-mile shape can give, and it is the same `buildFeaturePopup` DOM
 * so the two kinds of state layer read identically. Two things differ:
 *
 * - **The row is found by `_state`, not by `feature.id`.** The overlay's
 *   source IS its rows, so an index identifies one. This fill's source is the
 *   shared `stateShapes()` collection, whose only property is the FIPS — so
 *   the FIPS is the join, which is also what makes switching layers a matter
 *   of swapping one map of rows.
 * - **No `activeEntity`.** That highlights a row in the entity rail, and a
 *   shaded layer has no rail: it is a registry definition with a legend, and
 *   its rows are not in `internalFeatureData`.
 *
 * A state with a row but no number still gets its popup, and one with a
 * number but no row gets none: the popup is the row's business and the shade
 * is the value's.
 */
const attachStateChoroplethHandlers = (m: mapboxgl.Map): void => {
  if (stateChoroplethHandlers) return;
  let hovered: number | string | null = null;
  const clearHover = () => {
    // The source check is not ceremony: unlike an overlay's, which is removed
    // along with its layer and its handlers, this one is SHARED and outlives
    // every single shaded state layer — so a style reload can take it away
    // with the listeners still attached, and `removeFeatureState` throws for
    // a source that is not on the style.
    if (hovered !== null && m.getSource(STATE_SHAPE_SOURCE)) {
      m.removeFeatureState({ source: STATE_SHAPE_SOURCE, id: hovered }, "hover");
    }
    hovered = null;
  };
  /** The row under the pointer, or null — which is also "not clickable". */
  const rowAt = (e: mapboxgl.MapLayerMouseEvent) => {
    const fips = String(e.features?.[0]?.properties?._state ?? "");
    return stateChoroplethPopup?.rows.get(fips) ?? null;
  };

  const click = (e: mapboxgl.MapLayerMouseEvent) => {
    const context = stateChoroplethPopup;
    const row = rowAt(e);
    if (!context || !row) return;
    pointPopup?.remove();
    pointPopup = new mapboxgl.Popup({ closeButton: true, maxWidth: "380px", className: "popup-state" })
      .setLngLat(e.lngLat)
      .setDOMContent(popupContent(row, context.layer))
      .addTo(m);
  };
  const mousemove = (e: mapboxgl.MapLayerMouseEvent) => {
    // A state with no row has nothing to open, so it does not light up: the
    // lift means "there is something to read here", not "this is a polygon".
    if (!rowAt(e)) {
      m.getCanvas().style.cursor = "";
      clearHover();
      return;
    }
    m.getCanvas().style.cursor = "pointer";
    const id = e.features?.[0]?.id;
    if (id == null || id === hovered) return;
    clearHover();
    hovered = id;
    m.setFeatureState({ source: STATE_SHAPE_SOURCE, id }, { hover: true });
  };
  const mouseleave = () => {
    m.getCanvas().style.cursor = "";
    clearHover();
  };

  m.on("click", STATE_CHOROPLETH_LAYER, click);
  m.on("mousemove", STATE_CHOROPLETH_LAYER, mousemove);
  m.on("mouseleave", STATE_CHOROPLETH_LAYER, mouseleave);
  stateChoroplethHandlers = { click, mousemove, mouseleave, clearHover };
};

/** Nothing is attached while no shaded state layer is on — the fill is shared
 *  and stays on the style, so listeners left behind would keep answering
 *  clicks on a wash that is hidden. Taken off by reference, as Mapbox needs. */
const detachStateChoroplethHandlers = (): void => {
  const held = stateChoroplethHandlers;
  stateChoroplethHandlers = null;
  stateChoroplethPopup = null;
  if (!held) return;
  pointPopup?.remove();
  pointPopup = null;
  if (!map.value) return;
  held.clearHover();
  map.value.off("click", STATE_CHOROPLETH_LAYER, held.click);
  map.value.off("mousemove", STATE_CHOROPLETH_LAYER, held.mousemove);
  map.value.off("mouseleave", STATE_CHOROPLETH_LAYER, held.mouseleave);
};

/**
 * Join the selected shaded state layer's rows to the fill.
 *
 * **One request per slug.** `fetchInternalLayerValues` caches the whole
 * payload, and the rows travel in it — so this is the same promise
 * `useMapState` already awaited for the numbers, and asking for the rows
 * costs nothing on the wire. The numbers are in `internalStateValues`; the
 * rows are not, deliberately, because that store is read by the paint and
 * a map of popup text is not a number per state.
 *
 * The popup columns come off the MANIFEST, which `sharedManifest()` has
 * cached too: a shaded layer is a `LayerDefinition`, and a definition carries
 * a range and a gradient rather than a popup allowlist.
 */
const syncStateChoroplethPopup = async (): Promise<void> => {
  const layerId = selectedInternalStateLayers.value[0];
  if (!layerId || !map.value) return detachStateChoroplethHandlers();
  // Already joined to this layer — every repaint would otherwise re-await two
  // settled promises and rebuild the same map of rows.
  if (stateChoroplethPopup?.layerId === layerId) return;
  let entry: InternalLayerManifestEntry | undefined;
  let rows: Map<string, Record<string, string>>;
  try {
    const [manifest, payload] = await Promise.all([
      sharedManifest(),
      fetchInternalLayerValues(slugFromLayerId(layerId)),
    ]);
    entry = manifest.find((l) => l.id === layerId);
    rows = stateRowsByFips(payload);
  } catch (error) {
    console.warn("[layers] shaded state layer rows unavailable; no popup:", error instanceof Error ? error.message : error);
    return;
  }
  // The reader may have switched it off, or onto another shaded state layer,
  // while those settled.
  if (selectedInternalStateLayers.value[0] !== layerId || !map.value) return;
  // A layer with no popup columns ships no rows, and gets no handlers: the
  // promise "nothing is added until it is needed" holds for these too.
  if (!entry || rows.size === 0) return detachStateChoroplethHandlers();
  stateChoroplethPopup = {
    layerId,
    layer: {
      slug: entry.slug,
      name: entry.name,
      popupFields: entry.popupFields ?? [],
      detailFields: entry.detailFields ?? [],
    },
    rows,
  };
  attachStateChoroplethHandlers(map.value);
};

// Color calculation for transportation layers
const getColorForTransportationLayer = (
  geoID: string,
  layerId: string
): [number, number, number, number] => {
  const data = transportationData.value[geoID];
  if (!data) return [0, 0, 0, 0];

  if (layerId === "commute_time") {
    const value = data.commute_time_ordinal;
    if (value == null || value === 0) return [0, 0, 0, 0];

    // Ordinal scale 1-12 (1 = shortest, 12 = longest)
    const min = 1;
    const max = 12;
    const normalized = (value - min) / (max - min);
    const curved = Math.pow(normalized, 0.8);

    // Green (short commute) -> Yellow (medium) -> Red (long commute)
    let r: number, g: number, b: number;
    if (curved < 0.5) {
      // Green to Yellow
      const t = curved * 2;
      r = Math.round(t * 255);
      g = Math.round(180 + t * 75);
      b = 0;
    } else {
      // Yellow to Red
      const t = (curved - 0.5) * 2;
      r = 255;
      g = Math.round(255 - t * 255);
      b = 0;
    }

    return [r, g, b, 0.85];
  } else if (layerId === "drove_alone") {
    const value = data.pct_drove_alone;
    if (value == null) return [0, 0, 0, 0];

    // Percentage 0-100
    const normalized = Math.max(0, Math.min(1, value / 100));
    const curved = Math.pow(normalized, 0.8);

    // Light teal to dark teal
    const r = Math.round(78 - curved * 50);
    const g = Math.round(205 - curved * 80);
    const b = Math.round(196 - curved * 50);

    return [r, g, b, 0.85];
  } else if (layerId === "public_transit") {
    const value = data.pct_public_transit;
    if (value == null) return [0, 0, 0, 0];

    // Percentage 0-100 (often low values)
    const normalized = Math.max(0, Math.min(1, value / 50)); // Cap at 50% for better contrast
    const curved = Math.pow(normalized, 0.7);

    // Light purple to dark purple
    const r = Math.round(200 - curved * 45);
    const g = Math.round(150 - curved * 61);
    const b = Math.round(230 - curved * 48);

    return [r, g, b, 0.85];
  }

  return [0, 0, 0, 0];
};

const updateDiversityColors = () => {
  if (!map.value || !map.value.getLayer("diversity-layer")) return;

  const maxDiversityIndex = Math.max(
    ...Object.values(diversityData.value).map((d) => d.diversityIndex)
  );

  const expression: mapboxgl.Expression = [
    "interpolate",
    ["linear"],
    ["get", ["get", "GEOID"]],
    0,
    ["rgba", 128, 0, 128, 0],
    maxDiversityIndex,
    ["rgba", 128, 0, 128, 1],
  ];

  map.value.setPaintProperty("diversity-layer", "fill-color", expression);
};

// ========== the outlined counties ==========
/** Gated on the layers being there, not on `isStyleLoaded()`, which is false
 *  for a while after a map can be used. The load handler calls this too. */
const updateOutlined = (): void => {
  const ids = props.outlined;
  for (const layer of [MARKED_CASING_LAYER, MARKED_OUTLINE_LAYER]) {
    if (!map.value?.getLayer(layer)) return;
    map.value.setFilter(layer, geoIdFilter(ids) as mapboxgl.FilterSpecification);
    map.value.setLayoutProperty(layer, "visibility", ids.length ? "visible" : "none");
  }
};
watch(() => props.outlined.join(), updateOutlined);

/** The selected county: an outline in a rim, and a lighter fill so the roads
 *  and towns inside it show through. Gated the way `updateOutlined` is. */
const updateSelected = (): void => {
  const id = props.selectedGeoId;
  const widths = selectedWidths(!!id && props.outlined.includes(id));
  for (const [layer, width] of [
    [INSPECT_HALO_LAYER, widths.halo],
    [INSPECT_OUTLINE_LAYER, widths.outline],
  ] as const) {
    if (!map.value?.getLayer(layer)) return;
    map.value.setPaintProperty(layer, "line-width", width as Expression);
    if (id) map.value.setFilter(layer, ["==", ["get", "GEOID"], id]);
    map.value.setLayoutProperty(layer, "visibility", id ? "visible" : "none");
  }
  if (!map.value?.getLayer("county-choropleth")) return;
  map.value.setPaintProperty("county-choropleth", "fill-opacity",
    id ? ["case", ["==", ["get", "GEOID"], id], 0.4, 0.7] : 0.7);
};
watch(() => [props.selectedGeoId, props.outlined.join()], updateSelected);

// ========== recolour watchers ==========
// Recolor choropleth when scoring query or filters change
let recolorTimeout: ReturnType<typeof setTimeout> | null = null;
watch([scoringQuery, activeFilters], () => {
  // Debounce at 100ms to avoid jank during rapid slider movement
  if (recolorTimeout) clearTimeout(recolorTimeout);
  recolorTimeout = setTimeout(() => {
    updateChoroplethColors();
  }, 100);
}, { deep: true });

// The score's own blanks settle a tick after the toggle that repainted.
watch(noDataGeoIds, updateNoData);

// Phase 4c: re-render choropleth when the top-N set changes (limit toggled,
// limit value changed, or scoring query changed in a way that reorders ranks).
watch(topNGeoIds, () => {
  updateChoroplethColors();
});


/**
 * RU-3: the county tooltip's line for a drawn roll-up, or '' when this layer
 * is not one.
 *
 * "14 hospitals · show them" for the count, "3.2 per 10,000 · 14 hospitals ·
 * show them" for a rate when the count happens to be loaded, "no data" for a
 * county the roll-up does not cover. The words are `rollupMeasures`'s, so the
 * tooltip, the popup's reverse link and the specs cannot disagree about them;
 * what is here is reading the two values out of this map's state.
 *
 * The count's values are used only IF ALREADY LOADED: a tooltip may not issue
 * a request, and "3.2 per 10,000" on its own is a true sentence.
 */
const rollupLineFor = (layerId: string, geoId: string): string => {
  const def = internalLayers.value.find((l) => l.id === layerId);
  if (!def || !isRollupMeasure(def)) return "";
  const parent = def.parent as string;
  const value = internalLayerValues.value[layerId]?.[geoId];
  const countId = countMeasureId(parent);
  const count = countId === layerId ? value : internalLayerValues.value[countId]?.[geoId];
  return rollupTooltipLine({
    value,
    formatted: def.formatValue(value ?? null),
    isCount: isCountMeasure(def),
    count,
    noun: rollupNoun(internalLayers.value, parent),
  });
};

/**
 * DP-A9.5: move Mapbox's control corner so an open rail cannot cover it.
 *
 * Gated on the CORNER ELEMENT's presence, not on `isStyleLoaded()` — the
 * lesson of 2660bb1 and 5dae19a. mapbox-gl creates `.mapboxgl-ctrl-bottom-
 * right` when the first control is added there, which happens in
 * `onMounted`; the style has nothing to do with it, and waiting for the
 * style would mean an inset that sometimes silently never applied.
 */
const applyControlInset = (): void => {
  const container = map.value?.getContainer?.();
  if (!container) return;
  const corner = container.querySelector<HTMLElement>(".mapboxgl-ctrl-bottom-right");
  if (!corner) return;
  const inset = props.controlInset;
  corner.style.right = inset?.right ? `${inset.right}px` : "";
  corner.style.bottom = inset?.bottom ? `${inset.bottom}px` : "";
};

watch(() => props.controlInset, applyControlInset, { deep: true });

/**
 * The hover tooltip is built as an HTML string (it predates everything else
 * in here), so anything interpolated into it that came from a dataset — a
 * layer's name, a county's name — is escaped. Cheap, and it keeps a library
 * dataset called `Hospitals <2010` from writing markup into the page.
 */
const escapeHtml = (text: string): string =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// ========== the hover tooltip ==========
/**
 * DP-A9.8: this runs once per canvas.
 *
 * It was called twice — from `onMounted` and again from the map's `load`
 * handler — and each call built its OWN `mapboxgl.Popup` and attached its
 * own `mousemove` listener to `county-choropleth`. Both fired on every
 * hover, both added a popup at the same coordinate, and the reader got two
 * identical tooltips stacked on one county. The second call was not
 * redundant insurance; it was the bug.
 *
 * Idempotent rather than one-call-deleted, deliberately: both call sites are
 * right to ask (the layer-scoped listener may be attached before the layer
 * exists, which mapbox-gl allows), and a guard here cannot be undone by a
 * future third caller.
 */
let tooltipAttached = false;

const addTooltip = () => {
  if (!map.value || tooltipAttached) return;
  tooltipAttached = true;

  const tooltip = new mapboxgl.Popup({
    closeButton: false,
    closeOnClick: false,
  });

  const averages = {
    contamination: 8.767526188557614,
    blackPct: 9.052875828856244,
    diversityIndex: 0.32891281038322207,
    lifeExpectancy: 77.73516731016737,
  };

  map.value.on("mousemove", "county-choropleth", (e) => {
    // Phase 4f: hover outline + cursor cue. Skip when a rail is open
    // — the active county already has a heavier outline and clicks are
    // routed to the rail anyway, so the hover signal would compete.
    if (props.hoverTooltip) {
      const hoverGeo = e.features?.[0]?.properties?.GEOID;
      if (typeof hoverGeo === 'string' && map.value?.getLayer(HOVER_OUTLINE_LAYER)) {
        map.value.setFilter(HOVER_OUTLINE_LAYER, ["==", ["get", "GEOID"], hoverGeo]);
        map.value.setLayoutProperty(HOVER_OUTLINE_LAYER, "visibility", "visible");
      }
      if (map.value) map.value.getCanvas().style.cursor = 'pointer';
    }

    // Phase 4e cleanup: when the inspect rail or walkthrough rail is open,
    // the rail already shows the active county's stats — the hover popup
    // duplicates that content right next to the cursor. Suppress it so
    // the rail is the single source of "what is this county."
    if (!props.hoverTooltip) {
      tooltip.remove();
      return;
    }
    if (e.features && e.features.length > 0) {
      const feature = e.features[0];
      // Rendered county features always carry properties; `!` matches the
      // pre-existing runtime assumption (would have thrown on null before).
      const countyId = feature.properties!.GEOID;
      /**
       * DP-A9.1: through the one label owner.
       *
       * This read the polygon's bare `NAME` — "Livingston", never
       * "Livingston Parish" — and resolved the state through a fifth
       * hand-typed FIPS table that stopped at Wyoming, so hovering a Puerto
       * Rico municipio (which the map does draw) read "Unknown State".
       */
      const countyLabel = props.layers.countyLabel(countyId);

      // Add debugging for demographic data linking
      debugLog("County data lookup:", {
        countyId,
        hasData: !!diversityData.value[countyId],
        sampleDiversityKeys: Object.keys(diversityData.value).slice(0, 5),
        diversityDataFormat: diversityData.value[countyId],
      });

      const countyDiversityData = diversityData.value[countyId];
      // Entries can be a bare number (legacy shape); `.total` on a number is
      // undefined at runtime and falls through to 0 — the cast keeps that
      // exact behavior while satisfying the union type.
      const totalContamination =
        (countyContaminationCounts[countyId] as ContaminationData | undefined)
          ?.total || 0;

      const getColoredValue = (value: number, average: number) => {
        const color = value > average ? "green" : "red";
        return `<span style="color: ${color}">${value.toFixed(2)}</span>`;
      };
      const getColoredValueContam = (value: number, average: number) => {
        const color = value > average ? "red" : "green";
        return `<span style="color: ${color}">${Math.round(value)}</span>`;
      };

      const lifeExpValue = lifeExpectancyData.value[countyId]?.lifeExpectancy;
      const pctBlackValue = countyDiversityData?.pct_Black;
      const diversityValue = countyDiversityData?.diversityIndex;

      // Build active layers section
      let activeLayersHTML = '';

      // Helper to get layer name from registry
      const getLayerName = (layerId: string) => {
        return LAYER_REGISTRY[layerId]?.name || layerId;
      };

      // Helper to get raw value for a layer from the correct data map
      const getRawLayerValue = (layerId: string): any => {
        const reg = LAYER_REGISTRY[layerId];
        if (!reg) return undefined;
        if (isInternalLayerId(layerId)) return internalLayerValues.value[layerId]?.[countyId];
        const key = reg.dataKey;
        switch (layerId) {
          case 'combined_scores_v2':
            return combinedScoresV2Data.value[countyId]?.blo_score_v2;
          case 'diversity_index':
            return diversityValue;
          case 'pct_Black':
            return pctBlackValue;
          case 'life_expectancy':
            return lifeExpValue;
          case 'contamination':
            return totalContamination;
          case 'avg_weekly_wage':
          case 'median_income_by_race':
            return (economicData.value[countyId] as any)?.[key];
          case 'median_home_value':
          case 'median_property_tax':
          case 'homeownership_by_race':
            return (housingData.value[countyId] as any)?.[key];
          case 'poverty_by_race':
          case 'black_progress_index':
            return (equityData.value[countyId] as any)?.[key];
          case 'commute_time':
          case 'drove_alone':
          case 'public_transit':
            return (transportationData.value[countyId] as any)?.[key];
          default:
            return undefined;
        }
      };

      // Helper to get formatted value for a layer using registry formatValue
      const getLayerValue = (layerId: string) => {
        const reg = LAYER_REGISTRY[layerId];
        if (!reg) return '?';
        const landed = !isInternalLayerId(layerId) || !!internalLayerValues.value[layerId];
        const value = countyValueOf(layerId, getRawLayerValue(layerId), landed, countyId);
        return value === undefined ? NO_DATA_SENTENCE : reg.formatValue(value);
      };

      // Collect all active layers
      const activeLayers = [
        ...selectedDemographicLayers.value,
        ...selectedEconomicLayers.value,
        ...selectedHousingLayers.value,
        ...selectedEquityLayers.value,
        ...selectedTransportationLayers.value,
        ...selectedInternalLayers.value,
      ];

      // Add contamination if choropleth is showing
      if (showContaminationChoropleth.value) {
        activeLayers.push('contamination');
      }

      // Show custom score if multiple layers are selected
      let combinedScoreHTML = '';
      if (allSelectedLayers.value.length >= 2) {
        const countyScore = personalizedScores.value.get(countyId);
        const scoreDisplay = countyScore?.score != null ? `${countyScore.score.toFixed(1)} / 100` : 'no data';
        const missingCount = countyScore?.missingLayers?.length || 0;
        const missingNote = missingCount > 0 ? ` (${missingCount} layer${missingCount > 1 ? 's' : ''} unavailable)` : '';
        combinedScoreHTML = `
          <div style="background-color: #f0f8ff; padding: 8px; border-radius: 4px; margin-bottom: 8px;">
            <p style="margin: 0; font-size: 14px; font-weight: bold; color: #2c5f2d;">
              Your score: ${scoreDisplay}
            </p>
            <p style="margin: 4px 0 0 0; font-size: 11px; color: #555;">
              ${allSelectedLayers.value.length} layers weighted${missingNote}
            </p>
          </div>
        `;
      }

      if (activeLayers.length > 0) {
        activeLayersHTML = '<div style="border-bottom: 2px solid #ddd; padding-bottom: 8px; margin-bottom: 8px;">';
        activeLayers.forEach(layerId => {
          // RU-3: a drawn layer's roll-up answers in the units of the THING,
          // not in the units of a layer — "14 hospitals", and the way to go
          // and look at them. A county outside the layer's coverage reads
          // "no data": blank is not zero (Nick, 2026-12-09).
          const rollupLine = rollupLineFor(layerId, countyId);
          if (rollupLine) {
            // DP-A9.7: labelled like its siblings. A roll-up's line read
            // "1.0 per 10,000 residents · show them" with nothing saying
            // *what* there was one of — the one row in the tooltip with no
            // name on it.
            activeLayersHTML += `<p style="margin: 4px 0;" data-rollup="${layerId}"><strong>${escapeHtml(getLayerName(layerId))}:</strong> ${rollupLine}</p>`;
            return;
          }
          const name = getLayerName(layerId);
          const value = getLayerValue(layerId);
          activeLayersHTML += `<p style="margin: 4px 0;"><strong>${escapeHtml(name)}:</strong> ${value}</p>`;
        });
        activeLayersHTML += '</div>';
      }

      const tooltipContent = `
        <h3>${escapeHtml(countyLabel)}</h3>
        ${combinedScoreHTML}
        ${activeLayersHTML}
        <p>Total Population: ${countyDiversityData?.totalPopulation ? countyDiversityData.totalPopulation.toLocaleString() : "no data"}</p>
        <p>Percent Black: ${pctBlackValue != null ? pctBlackValue.toFixed(2) + "%" : "no data"}</p>
      `;

      tooltip.setLngLat(e.lngLat).setHTML(tooltipContent).addTo(map.value!);
    }
  });

  map.value.on("mouseleave", "county-choropleth", () => {
    tooltip.remove();
    // Phase 4f: clear the hover outline + restore default cursor.
    if (map.value?.getLayer(HOVER_OUTLINE_LAYER)) {
      map.value.setLayoutProperty(HOVER_OUTLINE_LAYER, "visibility", "none");
    }
    if (map.value) map.value.getCanvas().style.cursor = '';
  });
};

/** Phase 4f: hide the hover outline immediately when a rail opens — the
 *  active-county outline is heavier and would compete visually. */
watch(() => props.hoverTooltip, () => {
  if (!map.value || !map.value.getLayer(HOVER_OUTLINE_LAYER)) return;
  if (!props.hoverTooltip) {
    map.value.setLayoutProperty(HOVER_OUTLINE_LAYER, "visibility", "none");
    map.value.getCanvas().style.cursor = '';
  }
});

// ========== internal feature overlays — points (P5-24), lines (P7-3) ==========
/** Fetch an overlay layer's features and put them on the map. The paint is
 *  the layer module's business; what differs here is only what a click means
 *  and what "go to this feature" can mean for a shape with no one position. */
const showInternalFeatureLayer = async (layerId: string): Promise<void> => {
  const layer = internalFeatureLayers.value.find(l => l.id === layerId);
  if (!layer) return;
  try {
    const collection = await fetchInternalLayerFeatures(layer.slug);
    // Still selected and still logged in? (toggle-off or logout may have raced)
    if (!selectedInternalFeatureLayers.value.includes(layerId) || !internalUser.value) return;
    internalFeatureData.value = { ...internalFeatureData.value, [layerId]: collection };
    if (!map.value) return;
    await waitForStyle();
    if (!selectedInternalFeatureLayers.value.includes(layerId) || !map.value) return;
    // RU-3: place every point in its county as the layer lands, once, so
    // narrowing the overlay to a county later is a property comparison rather
    // than a second point-in-polygon pass at click time. The counties are on
    // by now — `waitForStyle` waits for them — and the collection is session-
    // cached, so a second map in the page inherits the tags.
    if (layer.geometry === "point") {
      tagCountyGeoids(collection.features, countiesData.value?.features ?? []);
    }
    addFeatureLayerToMap(map.value, layer, collection);
    // A layer switched on while a county narrowing is in force — the drill-
    // through does exactly that — must arrive narrowed, not whole.
    applyCountyFilter(layerId);
    // P7-9: restack every overlay that is on, bottom to top — state washes,
    // then lines, then points. Mapbox appends, so a state switched on last
    // would otherwise cover the features it is context for and take their
    // clicks.
    orderFeatureLayers(map.value, activeFeatureLayers());
    attachFeatureHandlers(layer);
  } catch (err) {
    console.warn("[layers] internal feature layer failed:", err instanceof Error ? err.message : err);
  }
};

/**
 * RU-3: reflect `pointCountyFilters` on one overlay.
 *
 * Gated on the layer's PRESENCE and nothing else — never on
 * `isStyleLoaded()`, which reads false from the moment a source is added
 * until the next render and so would drop the very filter the drill-through
 * just asked for, with no later event to retry it (2660bb1, 5dae19a).
 */
const applyCountyFilter = (layerId: string): void => {
  const layer = internalFeatureLayers.value.find((l) => l.id === layerId);
  const collection = internalFeatureData.value[layerId];
  if (!layer || !collection || !map.value) return;
  filterFeatureLayerToCounty(map.value, layer, collection, pointCountyFilters.value[layerId] || null);
};

// Narrowing is the state's decision — the tooltip's "show them", the chip's
// "clear" — and putting it on this map is ours. Every id either side of the
// change is re-applied, so dropping a filter restores the whole layer.
watch(
  () => ({ ...pointCountyFilters.value }),
  (now, before) => {
    for (const id of new Set([...Object.keys(now), ...Object.keys(before ?? {})])) {
      applyCountyFilter(id);
    }
  },
);

/** RU-3: outline one county, through the same layer hover uses — the cue the
 *  reverse link gives when it switches the map to the county view. */
const outlineCounty = (geoId: string): void => {
  if (!map.value?.getLayer(HOVER_OUTLINE_LAYER)) return;
  map.value.setFilter(HOVER_OUTLINE_LAYER, ["==", ["get", "GEOID"], geoId]);
  map.value.setLayoutProperty(HOVER_OUTLINE_LAYER, "visibility", "visible");
};

/** Registered once per layer id; Mapbox keeps layer-scoped listeners across
 *  remove/re-add. Which handlers a layer gets depends on its geometry. */
const attachFeatureHandlers = (layer: InternalFeatureLayer) => {
  if (!map.value || pointHandlersAttached.has(layer.id)) return;
  pointHandlersAttached.add(layer.id);
  if (layer.geometry === "line") return attachLineHandlers(layer, map.value);
  if (layer.geometry === "state") return attachStateHandlers(layer, map.value);
  attachPointHandlers(layer, map.value);
};

/** Click → popup, cluster click → zoom in, pointer cursor. */
const attachPointHandlers = (layer: InternalFeatureLayer, m: mapboxgl.Map) => {
  const ids = pointMapLayerIds(layer.id);
  m.on("click", ids.points, (e) => {
    const feature = e.features?.[0];
    if (!feature || feature.geometry.type !== "Point") return;
    const coords = feature.geometry.coordinates.slice(0, 2) as [number, number];
    pointPopup?.remove();
    pointPopup = new mapboxgl.Popup({ closeButton: true, maxWidth: "320px" })
      .setLngLat(coords)
      .setDOMContent(popupContent(feature.properties ?? {}, layer, countyPopupActions(layer, feature.properties ?? {})))
      .addTo(m);
    // Highlight the matching row in the entity rail (P5-28). Rendered
    // features carry tile-quantized coordinates, so match by label and
    // take the nearest candidate rather than an exact coordinate equality.
    const label = String(feature.properties?._label ?? "");
    const candidates = (internalFeatureData.value[layer.id]?.features ?? [])
      .map((f, index) => ({ index, f }))
      .filter(c => c.f.properties._label === label);
    let best: { index: number; d: number } | null = null;
    for (const c of candidates) {
      const at = anchorOfFeature(c.f);
      if (!at) continue;
      const d = Math.hypot(at[0] - coords[0], at[1] - coords[1]);
      if (!best || d < best.d) best = { index: c.index, d };
    }
    activeEntity.value = best && best.d < 0.01 ? { layerId: layer.id, index: best.index } : null;
  });
  m.on("click", ids.clusters, (e) => {
    const feature = e.features?.[0];
    if (!feature || feature.geometry.type !== "Point") return;
    const clusterId = feature.properties?.cluster_id;
    const source = m.getSource(featureSourceId(layer.id)) as mapboxgl.GeoJSONSource | undefined;
    if (!source || clusterId == null) return;
    const coords = feature.geometry.coordinates.slice(0, 2) as [number, number];
    source.getClusterExpansionZoom(clusterId, (err, zoom) => {
      if (err || zoom == null) return;
      m.easeTo({ center: coords, zoom });
    });
  });
  for (const id of [ids.points, ids.clusters]) {
    m.on("mouseenter", id, () => { m.getCanvas().style.cursor = "pointer"; });
    m.on("mouseleave", id, () => { m.getCanvas().style.cursor = ""; });
  }
};

/**
 * A line's handlers (P7-3). Three decisions live here, and they are the three
 * a shape with no single position forces:
 *
 * - **The popup anchors where you clicked** (`e.lngLat`), not at some computed
 *   centre. A 200-mile corridor has no "position"; the honest answer to "where
 *   is this line" is "where you touched it", and a popup that opens 80 miles
 *   from the pointer reads as a different feature's.
 * - **Hover widens the line it would take.** Transmission corridors cross, and
 *   on a 2 px stroke there is no other way to see which one is under the
 *   pointer. `feature-state` + the source's generated ids do it in the paint,
 *   so no re-render is involved.
 * - **The clicked row is matched by the feature's id, not by label + nearest
 *   coordinate** as a point's is. `generateId` numbers features by their index
 *   in the collection, so the rail row is exact — which matters because a
 *   click on a long line is nowhere near the vertex that stands for it.
 */
const attachLineHandlers = (layer: InternalFeatureLayer, m: mapboxgl.Map) => {
  const ids = lineMapLayerIds(layer.id);
  let hovered: number | string | null = null;
  const clearHover = () => {
    if (hovered !== null) m.removeFeatureState({ source: featureSourceId(layer.id), id: hovered }, "hover");
    hovered = null;
  };

  m.on("click", ids.hit, (e) => {
    const feature = e.features?.[0];
    if (!feature) return;
    pointPopup?.remove();
    pointPopup = new mapboxgl.Popup({ closeButton: true, maxWidth: "320px" })
      .setLngLat(e.lngLat)
      .setDOMContent(popupContent(feature.properties ?? {}, layer))
      .addTo(m);
    const index = typeof feature.id === "number" ? feature.id : Number(feature.id);
    const total = internalFeatureData.value[layer.id]?.features.length ?? 0;
    activeEntity.value = Number.isInteger(index) && index >= 0 && index < total ? { layerId: layer.id, index } : null;
  });

  m.on("mousemove", ids.hit, (e) => {
    m.getCanvas().style.cursor = "pointer";
    const id = e.features?.[0]?.id;
    if (id == null || id === hovered) return;
    clearHover();
    hovered = id;
    m.setFeatureState({ source: featureSourceId(layer.id), id }, { hover: true });
  });
  m.on("mouseleave", ids.hit, () => {
    m.getCanvas().style.cursor = "";
    clearHover();
  });
};

/**
 * A state's handlers (P7-9). Deliberately the line's, with the fill as the
 * hit target instead of an invisible twin:
 *
 * - **The popup anchors where you clicked.** A state has no position either,
 *   and a popup for Georgia opening on the Georgia/Florida line reads as
 *   Florida's. This is P7-3's rule holding for the same reason.
 * - **Hover lifts the wash and thickens the outline.** At 18% opacity a state
 *   is scenery; the lift is what says the thing under the pointer is clickable
 *   and which of two neighbours it is. `feature-state` does it in the paint.
 * - **The clicked row is matched by `feature.id`**, which `generateId` makes
 *   the index in the collection. A state has no coordinate to match on at all,
 *   so the point layer's label-plus-nearest-vertex rule has nothing to work
 *   with here.
 */
const attachStateHandlers = (layer: InternalFeatureLayer, m: mapboxgl.Map) => {
  const ids = stateMapLayerIds(layer.id);
  let hovered: number | string | null = null;
  const clearHover = () => {
    if (hovered !== null) m.removeFeatureState({ source: featureSourceId(layer.id), id: hovered }, "hover");
    hovered = null;
  };

  m.on("click", ids.fill, (e) => {
    const feature = e.features?.[0];
    if (!feature) return;
    pointPopup?.remove();
    pointPopup = new mapboxgl.Popup({ closeButton: true, maxWidth: "380px", className: "popup-state" })
      .setLngLat(e.lngLat)
      .setDOMContent(popupContent(feature.properties ?? {}, layer))
      .addTo(m);
    const index = typeof feature.id === "number" ? feature.id : Number(feature.id);
    const total = internalFeatureData.value[layer.id]?.features.length ?? 0;
    activeEntity.value = Number.isInteger(index) && index >= 0 && index < total ? { layerId: layer.id, index } : null;
  });

  m.on("mousemove", ids.fill, (e) => {
    m.getCanvas().style.cursor = "pointer";
    const id = e.features?.[0]?.id;
    if (id == null || id === hovered) return;
    clearHover();
    hovered = id;
    m.setFeatureState({ source: featureSourceId(layer.id), id }, { hover: true });
  });
  m.on("mouseleave", ids.fill, () => {
    m.getCanvas().style.cursor = "";
    clearHover();
  });
};

/** The map side of an overlay going on or off. The selection itself is
 *  `useMapState`'s, so this reacts to it rather than owning it — which is also
 *  what puts the overlays back on a style this canvas has just rebuilt. */
const syncPointLayers = (now: string[], before: string[] = []) => {
  for (const id of before) {
    if (now.includes(id)) continue;
    if (map.value) removeFeatureLayerFromMap(map.value, id);
    pointPopup?.remove();
    pointPopup = null;
  }
  for (const id of now) {
    if (before.includes(id)) continue;
    void showInternalFeatureLayer(id);
  }
};

/** Wait (up to 10 s) for a point layer's features to land after it was
 *  switched on. Callers that need the data — a deep link's frame, the chat
 *  tool's fly-to, a `?focus=` label — all go through here. */
const waitForPointData = async (layerId: string): Promise<InternalFeatureCollection | null> => {
  for (let i = 0; i < 50 && !internalFeatureData.value[layerId]; i++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return internalFeatureData.value[layerId] ?? null;
};

/**
 * P5-26: the chat's `show_layer` tool. Public ids go through the category
 * toggles; internal ids only resolve while logged in (the manifest is empty
 * otherwise, so the model gets "not available"). Resolves to the line the
 * answer reads back, or null when this session has no such layer.
 */
const showLayer = async (layerId: string, on: boolean): Promise<string | null> => {
  const county = internalLayers.value.find(l => l.id === layerId);
  if (county) {
    const isOn = selectedInternalLayers.value.includes(layerId);
    if (on !== isOn) props.layers.toggle.internal(layerId);
    return `${county.name} is now ${on ? 'on' : 'off'}.`;
  }
  const overlay = internalFeatureLayers.value.find(l => l.id === layerId);
  if (overlay) {
    const isOn = selectedInternalFeatureLayers.value.includes(layerId);
    if (on !== isOn) props.layers.toggle.points(layerId);
    if (on) {
      const collection = await waitForPointData(layerId);
      const bbox = collection?.bbox ?? (collection ? boundsForFeatures(collection.features) : null);
      if (bbox && map.value) map.value.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 60, maxZoom: 10, duration: 800 });
      // The count says what it counted: "3 lines", never "3 points".
      const noun = overlay.geometry === "line" ? "line" : overlay.geometry === "state" ? "state" : "point";
      const counted = collection?.count != null ? ` (${collection.count} ${noun}${collection.count === 1 ? '' : 's'})` : '';
      return `${overlay.name} is now on${counted}.`;
    }
    return `${overlay.name} is now off.`;
  }
  // P5-74: a contamination site layer is not in the registry, so its name
  // comes from its own definition — and switching it on waits for the fetch.
  const publicName = LAYER_REGISTRY[layerId]?.name
    ?? contaminationLayers.find(l => l.id === layerId)?.name
    ?? layerId;
  if (!on) {
    const wasOn = ensurePublicLayerOff(layerId);
    return wasOn === null ? null : `${publicName} is now off.`;
  }
  if (!(await ensurePublicLayerOn(layerId))) return null;
  const site = contaminationLayers.find(l => l.id === layerId);
  if (site && site.status === "error") return `${publicName} could not be loaded — the data did not download.`;
  return `${publicName} is now on.`;
};

// ========== entity focus + feature popups (P5-28, lines in P7-3) ==========
/**
 * Go to one feature of an overlay layer — a rail row, a `?focus=` link, the
 * chat's fly-to.
 *
 * **A point flies to itself; anything with an extent is FRAMED.** Easing to a
 * line's anchor at zoom 9 would show three miles of a hundred-mile corridor and
 * no sense of where it runs — "show me this transmission line" means the line,
 * so its own extent is the frame. `maxZoom` keeps a short stub from zooming to
 * street level. The popup still opens at the anchor vertex, because a popup
 * needs one coordinate and that one is on the wire.
 *
 * P7-9 makes that a rule about shape rather than a case for lines: a state is
 * framed too, and more obviously — "show me Georgia" could not mean anything
 * else. A point is the only geometry that IS a position, so it is the only one
 * that flies to one.
 */
const focusEntity = (target: EntityRef) => {
  const layer = internalFeatureLayers.value.find(l => l.id === target.layerId);
  const feature = internalFeatureData.value[target.layerId]?.features[target.index];
  if (!layer || !feature || !map.value) return;
  const anchor = anchorOfFeature(feature);
  if (!anchor) return;
  activeEntity.value = target;
  const extent = layer.geometry === "point" ? null : boundsOfFeature(feature);
  if (extent) {
    map.value.fitBounds([[extent[0], extent[1]], [extent[2], extent[3]]], { padding: 60, maxZoom: 12, duration: 700 });
  } else {
    map.value.easeTo({ center: anchor, zoom: Math.max(map.value.getZoom(), 9) });
  }
  pointPopup?.remove();
  pointPopup = new mapboxgl.Popup({ closeButton: true, maxWidth: "320px" })
    .setLngLat(anchor)
    .setDOMContent(popupContent(feature.properties ?? {}, layer, countyPopupActions(layer, feature.properties ?? {})))
    .addTo(map.value);
};

/**
 * What the popup builder needs off a layer, and all it needs: a title, the
 * two column lists, and the slug the "Open record" link is built from.
 *
 * Structural rather than `InternalFeatureLayer`, because the popup now has
 * two kinds of caller (2026-12-08). An overlay layer satisfies this as it
 * stands; a SHADED state layer is a registry definition and not an overlay at
 * all, so it hands over the same four fields off its manifest entry instead
 * of being dressed up as a drawn layer it is not.
 */
type PopupLayer = {
  slug: string;
  name: string;
  popupFields: string[];
  detailFields?: string[];
  /** DP-A9.10: `buildFeaturePopup` titles a LINE differently from a point or
   *  a state — a line's label is its voltage, not its name. */
  geometry?: string;
};

/** RU-3: one more thing a popup can offer — a control that changes what this
 *  map draws. A label and what pressing it does, so the DOM here stays dumb.
 *  DP-A9.9 makes it a LIST: the drill-through and the reverse link are two
 *  different acts and were sharing one button. */
interface PopupAction {
  label: string;
  testid: string;
  run: () => void;
}

/** Popup DOM for a feature: fields + an in-app "Open record" link (P5-36)
 *  that routes through the SPA instead of reloading the page, plus (RU-3) the
 *  way from one point to the county view of its whole layer. */
const popupContent = (
  properties: Record<string, unknown>,
  layer: PopupLayer,
  actions: PopupAction[] = [],
): HTMLElement => {
  const el = buildFeaturePopup(properties, layer, recordHrefFor(layer, properties));
  for (const action of actions) {
    // A button, not a link: it changes what this map is drawing and goes
    // nowhere. Inserted before the layer footer so the popup still ends with
    // what layer it belongs to.
    const button = document.createElement("button");
    button.type = "button";
    button.className = "popup-rollup";
    button.dataset.testid = action.testid;
    button.textContent = action.label;
    button.addEventListener("click", action.run);
    el.insertBefore(button, el.querySelector(".popup-layer"));
  }
  el.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement | null)?.closest?.("a[data-internal]") as HTMLAnchorElement | null;
    if (!a) return;
    e.preventDefault();
    void router.push(a.getAttribute("href") ?? "/");
  });
  return el;
};

/**
 * DP-A10: "Open record →" names the ROW, not a search for its label.
 *
 * The link was `/library/<slug>?tab=data&q=<label>` — a text search over the
 * dataset, which lands on a filtered table and finds the wrong row whenever
 * two records share a name. The server already stamps `_key` on every
 * feature (the dataset's declared row-key column), and `DatasetView` already
 * reads `?row=<key>` and opens that one row's drawer — fetching it directly
 * when it is not on the current page. So the precise link existed on both
 * ends and the popup was the only thing still guessing.
 *
 * Falls back to the label search when a dataset declares no row key: a
 * search that finds the row is better than no link at all.
 */
const recordHrefFor = (layer: PopupLayer, properties: Record<string, unknown>): string | undefined => {
  const key = String(properties._key ?? "").trim();
  if (key) return rowUrl(layer.slug, key);
  const label = String(properties._label ?? "").trim();
  return label ? recordUrl(layer.slug, label) : undefined;
};

/**
 * How many of this layer's points are in one county (DP-A9.9).
 *
 * The count measure first — it is the server's own number and it covers
 * counties whose points are not in view. Failing that, the features this
 * canvas has already loaded, which all carry `_geoid` (RU-3 stamps it so
 * narrowing an overlay is a lookup). That second path is why the popup now
 * says "all 14 in Fulton County, GA" rather than "all in Fulton County, GA":
 * the count measure is only loaded once somebody has drawn the county view,
 * so on the points view — the one the popup is opened from — it never was.
 */
const pointsInCounty = (layerId: string, geoId: string): number | null => {
  const measured = internalLayerValues.value[countMeasureId(layerId)]?.[geoId];
  if (typeof measured === "number" && Number.isFinite(measured)) return measured;
  const features = internalFeatureData.value[layerId]?.features;
  if (!features) return null;
  let n = 0;
  for (const feature of features) {
    if (String(feature.properties?.[GEOID_PROPERTY] ?? "") === geoId) n++;
  }
  return n;
};

/**
 * The two county controls a point's popup offers (DP-A9.9).
 *
 * `all 14 in Fulton County, GA` is the DRILL-THROUGH: it keeps the dots and
 * narrows them to that county, with the chip beside the legend saying so and
 * offering the way out. It used to call `showCountyRollup`, which took the
 * dots away and replaced them with a choropleth — so the one control a
 * reader would press to see *the rest of these points* was the control that
 * deleted them. The flip to the county view is still worth offering; it is
 * now its own labelled button, which is what it always should have been.
 *
 * Offered only where there is somewhere to go: a point that was placed in a
 * county (`_geoid`), on a layer the server publishes a roll-up for.
 */
const countyPopupActions = (
  layer: InternalFeatureLayer,
  properties: Record<string, unknown>,
): PopupAction[] => {
  if (layer.geometry !== "point") return [];
  const geoId = String(properties[GEOID_PROPERTY] ?? "");
  if (!geoId) return [];
  if (!internalLayers.value.some((def) => def.parent === layer.id && isRollupMeasure(def))) return [];
  const countyLabel = props.layers.countyLabel(geoId);
  return [
    {
      label: allInCountyLabel(pointsInCounty(layer.id, geoId), countyLabel),
      testid: "popup-county-points",
      run: () => {
        props.layers.showPointsInCounty(layer.id, geoId);
        outlineCounty(geoId);
        pointPopup?.remove();
      },
    },
    {
      label: "By county",
      testid: "popup-county-rollup",
      run: () => {
        props.layers.showCountyRollup(layer.id);
        outlineCounty(geoId);
        pointPopup?.remove();
      },
    },
  ];
};


// ========== public layers on and off — a deep link, a saved view, the chat tool ==========
/** Turn a public layer on by id through its category toggle (no-op if
 *  unknown). Async because a contamination site layer fetches its GeoJSON on
 *  the way on (P5-74) — the callers narrate the result, so they wait for it. */
const ensurePublicLayerOn = async (id: string): Promise<boolean> => {
  const categories: [{ id: string }[], string[], (id: string) => void][] = [
    [demographicLayers, selectedDemographicLayers.value, props.layers.toggle.demographic],
    [economicLayers, selectedEconomicLayers.value, props.layers.toggle.economic],
    [housingLayers, selectedHousingLayers.value, props.layers.toggle.housing],
    [equityLayers, selectedEquityLayers.value, props.layers.toggle.equity],
    [transportationLayers, selectedTransportationLayers.value, props.layers.toggle.transportation],
  ];
  for (const [defs, selected, toggle] of categories) {
    if (defs.some(l => l.id === id)) {
      if (!selected.includes(id)) toggle(id);
      return true;
    }
  }
  const site = contaminationLayers.find(l => l.id === id);
  if (site) {
    if (!site.visible) await toggleContaminationLayer(id);
    return true;
  }
  if (id === "contamination") {
    if (!showContaminationChoropleth.value) props.layers.toggle.contaminationChoropleth();
    return true;
  }
  return false;
};

/** Turn a public layer off by id (null = unknown id, false = already off). */
const ensurePublicLayerOff = (id: string): boolean | null => {
  const categories: [{ id: string }[], string[], (id: string) => void][] = [
    [demographicLayers, selectedDemographicLayers.value, props.layers.toggle.demographic],
    [economicLayers, selectedEconomicLayers.value, props.layers.toggle.economic],
    [housingLayers, selectedHousingLayers.value, props.layers.toggle.housing],
    [equityLayers, selectedEquityLayers.value, props.layers.toggle.equity],
    [transportationLayers, selectedTransportationLayers.value, props.layers.toggle.transportation],
  ];
  for (const [defs, selected, toggle] of categories) {
    if (defs.some(l => l.id === id)) {
      if (selected.includes(id)) {
        toggle(id);
        return true;
      }
      return false;
    }
  }
  const site = contaminationLayers.find(l => l.id === id);
  if (site) {
    if (!site.visible) return false;
    hideContaminationLayer(site);
    afterContaminationChange();
    return true;
  }
  if (id === "contamination") {
    if (showContaminationChoropleth.value) {
      props.layers.toggle.contaminationChoropleth();
      return true;
    }
    return false;
  }
  return null;
};

// ========== overlay map layer ids (the click guard) ==========
/** Map layer ids of active overlay layers that exist right now, for the click
 *  hit-test that stops a click on a feature from also opening the county
 *  underneath it. A line's wide transparent hit layer is in here — without it
 *  clicking a transmission line would inspect the county it crosses. */
const existingPointMapLayerIds = (): string[] => {
  if (!map.value) return [];
  return allFeatureMapLayerIds(activeFeatureLayers()).filter(id => !!map.value!.getLayer(id));
};

/** The overlay layers that are switched on and known to the manifest — what
 *  the click guard hit-tests and what `orderFeatureLayers` restacks. */
const activeFeatureLayers = (): InternalFeatureLayer[] =>
  selectedInternalFeatureLayers.value
    .map(id => internalFeatureLayers.value.find(l => l.id === id))
    .filter((l): l is InternalFeatureLayer => !!l);

// ========== moving the map ==========

/** Open a county: tell the host (which may put a rail or a modal on it) and
 *  frame it. The canvas itself has no notion of a "selected" county. */
const inspectCounty = (geoId: string): void => {
  if (!geoId) return;
  emit("county-click", geoId);
  zoomToGeoId(geoId);
};

/** Frame a box — what a `?fit=bbox:…` link and a point layer's extent use. */
const fitToBbox = (
  bbox: [number, number, number, number],
  opts: Pick<MapFitRequest, "padding" | "maxZoom" | "duration"> = {},
): boolean => {
  if (!map.value) return false;
  map.value.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], {
    padding: opts.padding ?? 60,
    maxZoom: opts.maxZoom ?? 10,
    duration: opts.duration ?? 900,
  });
  return true;
};

/** The declarative form of the two above: a host sets `fit` and the canvas
 *  moves. A page showing its own filtered rows frames them this way. */
const applyFit = (request: MapFitRequest | null | undefined): void => {
  if (!request) return;
  const { padding, maxZoom, duration } = request;
  if (request.bbox) fitToBbox(request.bbox, { padding, maxZoom, duration });
  else if (request.geoIds?.length) fitToGeoIds(request.geoIds, { padding, maxZoom, duration });
  // A saved viewport is a decision, not a frame to compute: jump, don't fit.
  else if (request.center && typeof request.zoom === "number") {
    map.value?.jumpTo({ center: request.center, zoom: request.zoom });
  }
};

/** Round to this many decimal places — five for a coordinate (~1 m), two for
 *  a zoom level. Keeps a working set's saved framing from drifting on every
 *  rebuild of the same number and keeps the stored JSON readable. */
const round = (n: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
};

/**
 * MW-5: tell `MapLayerState.viewport` where the map is now, so a host saving
 * a working set (`SaveAsSetControl`) can read it without holding the
 * `mapboxgl.Map` itself. Written on `load` (the viewport nobody chose, but
 * the one the set opens on if no further `?focus=`/`fit` moves it) and on
 * every `moveend` after — no debounce, because `moveend` already fires once
 * per pan/zoom gesture rather than per frame.
 */
const writeViewport = (): void => {
  if (!map.value) return;
  const [lng, lat] = map.value.getCenter().toArray();
  mapViewport.value = { center: [round(lng, 5), round(lat, 5)], zoom: round(map.value.getZoom(), 2) };
};

watch(() => props.fit, (request) => applyFit(request), { deep: true });
watch(() => props.focusGeoId, (geoId) => {
  if (geoId) zoomToGeoId(geoId, { regional: true });
});

// ========== MW-2: the record the pane was opened on ==========
/** The focus already honoured, as `<layerId>:<label>` — so a late manifest
 *  cannot re-open a popup the reader has since closed. Cleared again when the
 *  label matched nothing, which is the one case worth another go. */
let focusApplied = "";

/**
 * Fly to one record of a point layer and open its popup.
 *
 * Three things have to have happened first, in an order nobody controls: the
 * manifest has to have described the layer, the layer has to be on, and its
 * features have to have landed. The guard covers the first, the shared helper
 * waits for the third, and the watcher below re-runs this when the manifest
 * arrives after the request did — which is the common case for a pane, where
 * the host sets `focus` in the same breath as the layer.
 */
const applyFocus = async (target: MapFocus | null | undefined): Promise<void> => {
  if (!target) return;
  const key = `${target.layerId}:${target.label}`;
  if (key === focusApplied) return;
  if (!internalFeatureLayers.value.some(l => l.id === target.layerId)) return;
  // And not until the layer is ON: its features are fetched by switching it
  // on, so waiting before that is waiting for a request nobody has made.
  if (!selectedInternalFeatureLayers.value.includes(target.layerId)) return;
  focusApplied = key;
  if (!(await focusPointByLabel({ waitForPointData, focusEntity }, target))) focusApplied = "";
};

watch(
  () => [
    props.focus?.layerId ?? "",
    props.focus?.label ?? "",
    internalFeatureLayers.value.length,
    selectedInternalFeatureLayers.value.length,
  ],
  () => void applyFocus(props.focus),
);

// A point overlay going on or off is the state's call; putting it on this
// map is ours.
watch(
  () => [...selectedInternalFeatureLayers.value],
  (now, before) => syncPointLayers(now, before),
);

// ========== the tool context ==========

/**
 * What the chat's map tools drive. The public map builds its own context on
 * top of this one (it has a ranking panel and a land search to offer); a page
 * that only has a canvas uses this as it stands, which is what `/chat` does:
 * `executeTool(name, args, ctx)` with the four map tools, while every library
 * tool stays on the server.
 */
const toolContext: ToolContext = {
  get map() { return map.value; },
  applyQueryState: (input) => { props.query.apply(input); },
  openCountyModal: (geoId) => { inspectCounty(geoId); },
  /** No ranking panel here — the public map's context overrides this. */
  toggleRankingPanel: () => {},
  /** No listings panel here either; framing the county is the useful half. */
  triggerHousingSearch: (county) => { zoomToGeoId(county.geoId); },
  zoomToGeoId: (geoId) => { zoomToGeoId(geoId); },
  showLayer,
  // DW-3: the record navigator is in the HOST's pane overlay, so a row click
  // there reaches the map through this rather than through a template ref the
  // host does not have (the canvas is an async component inside `MapPane`).
  focusEntity: (target) => { focusEntity(target); },
  getTopRankedCounties: async (limit) => {
    // The scoring pipeline is a chain of synchronous lazy computeds
    // (selected-layer refs → all → scoringQuery → scores → ranked), so a read
    // here is already settled the moment applyQueryState's ref writes return.
    // One nextTick drains any pending reactive effects deterministically —
    // no arbitrary sleep.
    await nextTick();
    return props.query.topRanked(limit);
  },
};

// ========== lifecycle ==========

let releaseRepaint: (() => void) | null = null;

onMounted(async () => {
  mapboxgl.accessToken = MAPBOX_ACCESS_TOKEN;

  // A toggle repaints as synchronously as it did when the state and the paint
  // lived in one component.
  releaseRepaint = props.query.onRepaint(() => {
    updateChoroplethVisibility();
    updateChoroplethColors();
    // The state fill's own half. Async because the first shaded state layer
    // has to dissolve the outlines; a toggle still repaints the county fill
    // as synchronously as it ever did.
    void syncStateChoropleth();
  });

  // P5-87: the county files go out first and nothing awaits them here. The
  // map is constructed in the same tick, so the Mapbox style, the tiles and
  // the two county fetches are all in flight together — the basemap paints
  // while the counties are still downloading, instead of after.
  const countyDataReady = startCountyDataLoad();

  // Guard against the case where the component has been torn down or the
  // template ref is not bound yet. The error is benign — Vite HMR can
  // disconnect the container — but the stack trace is noisy.
  if (!mapContainer.value) {
    console.warn("Map container not ready; skipping map init.");
    return;
  }
  map.value = new mapboxgl.Map({
    container: mapContainer.value,
    style: "mapbox://styles/mapbox/light-v10",
    center: MAP_CONFIG.DEFAULT_CENTER,
    zoom: MAP_CONFIG.DEFAULT_ZOOM,
    ...(props.home == null ? {} : {
      bounds: MAP_CONFIG.HOME_BOUNDS,
      fitBoundsOptions: { padding: props.home, maxZoom: MAP_CONFIG.DEFAULT_ZOOM },
    }),
  });
  // A handle for dev tools and for the e2e build (`VITE_E2E=1`, set by
  // `npm run test:e2e`): the deep-link specs read the map's layers and
  // bounds through it. Never set in a production build, and claimed by one
  // canvas per page — the public map — so a pane cannot shadow it.
  if (props.exposeHandle && (import.meta.env.DEV || import.meta.env.VITE_E2E === "1")) {
    (window as unknown as { __bloMap?: mapboxgl.Map }).__bloMap = map.value;
  }

  // The host can drive the map from here on: the tools only need the map to
  // exist, not the counties to have landed.
  emit("ready", toolContext);

  // map.value is assigned a few lines up; the `!`s below exist because the
  // intervening calls make TS drop the non-null narrowing on the ref.
  map.value!.on("load", async function () {
    debugLog("Map loaded");
    // MW-5: the viewport nobody chose — where the map opened — so a working
    // set saved before the reader ever pans has something to remember.
    writeViewport();

    // Wait for style to be fully loaded
    if (!map.value?.isStyleLoaded()) {
      await new Promise((resolve) => map.value?.once("style.load", resolve));
    }

    // P5-87: the basemap is now painting. Everything below needs the county
    // files, which are still in flight as often as not — so this is where the
    // wait happens, not before the map was built. A failed fetch leaves the
    // basemap (and the panning, and the host's chrome) working.
    if (!(await countyDataReady) || !map.value || !countiesData.value) {
      console.warn("County data unavailable; map is up without the choropleth.");
      return;
    }

    addCountyChoroplethLayer();
    // P5-74: the overlay's job is done the moment the choropleth can paint.
    // Everything below this line is either instant or on demand.
    loadedFilesCount.value = COUNTY_DATA_FILES;
    layersLoaded.value = true;

    addCountyOverlayLayers(map.value!);
    updateOutlined();
    updateSelected();

    // Add diversity layer
    await addDiversityLayer(map.value!);

    addTooltip();

    // P5-74: no contamination GeoJSON is fetched at startup. A remount gets a
    // fresh Mapbox style, though, so a layer this session already had on has
    // to be put back on it — and only that re-fetches (from the HTTP cache).
    for (const layer of contaminationLayers) {
      layer.status = undefined;
      if (layer.visible) void showContaminationLayer(layer);
    }
    // Same for point overlays the state already had on when this canvas
    // mounted — a pane that is closed and opened again gets them back.
    syncPointLayers([...selectedInternalFeatureLayers.value], []);

    // Set initial choropleth visibility based on pre-selected layers.
    // MW-4: through the same rule every later repaint uses, rather than a
    // second copy of it that read the flag alone — the copy was how a pane
    // whose selection was empty still got a county layer on its first paint.
    updateChoroplethVisibility();
    // And a shaded state layer the state already had on when this canvas
    // mounted — a deep link, or a pane closed and opened again. It can only
    // happen now: the polygons are dissolved from the county file.
    void syncStateChoropleth();

    // Whatever the host wanted framed before the polygons existed.
    applyFit(props.fit);
    if (props.focusGeoId) zoomToGeoId(props.focusGeoId, { regional: true });
    // MW-2: and whichever record it was opened on, once that layer lands.
    void applyFocus(props.focus);

    // The host's own overlays and deferred work can go on now.
    emit("counties-ready");
  });

  // Check if the style is already loaded (it might be if we're using a local style)
  if (map.value!.isStyleLoaded()) {
    debugLog("Style already loaded");
    addCountyChoroplethLayer();
  }

  // Add a listener for the 'styledata' event, which fires when the map's style is fully loaded
  map.value!.on("styledata", () => {
    addCountyChoroplethLayer();
  });

  // MW-5: every pan/zoom gesture fires this once at its end — no debounce
  // needed, unlike a drag or a slider.
  map.value!.on("moveend", () => writeViewport());

  map.value!.on("click", (e) => {
    // Marker clicks bubble to the map's click event in mapbox-gl. Without
    // this guard, clicking a property pin would also fire the county
    // click handler — which the host turns into an inspect, wiping the
    // active land search. Bail when the original DOM click target is inside
    // a marker.
    const target = (e.originalEvent?.target as HTMLElement | null);
    if (target && target.closest(".mapboxgl-marker")) {
      debugLog("Click landed on a marker — skipping county inspect");
      return;
    }
    // P5-24: a click on an internal point or cluster is handled by the
    // layer's own listener — don't also inspect the county underneath.
    const pointLayerIds = existingPointMapLayerIds();
    if (pointLayerIds.length > 0) {
      const hits = map.value?.queryRenderedFeatures(e.point, { layers: pointLayerIds });
      if (hits && hits.length > 0) return;
    }
    // 2026-12-08: and a click on a shaded state that HAS a popup row is
    // answered by the state fill's own listener, so the county under it is
    // not also inspected. P7-9's rule for the popup-only wash, narrowed to
    // the states that actually open something: a shaded layer with no popup
    // columns, or one whose rows do not cover this state, leaves county
    // inspect exactly as it was — which matters because the shade is
    // edge-to-edge and the counties are drawn over it to be read against it.
    if (stateChoroplethPopup && map.value?.getLayer(STATE_CHOROPLETH_LAYER)) {
      const states = map.value.queryRenderedFeatures(e.point, { layers: [STATE_CHOROPLETH_LAYER] });
      const fips = String(states?.[0]?.properties?._state ?? "");
      if (fips && stateChoroplethPopup.rows.has(fips)) return;
    }
    const features = map.value?.queryRenderedFeatures(e.point, {
      layers: ["county-choropleth"],
    });
    if (features && features.length > 0) {
      const countyId = features[0].properties?.GEOID;
      if (!countyId) return;
      // RU-3: when the only thing shaded is a point layer's roll-up, a county
      // IS its points — so the click is the tooltip's "show them" rather than
      // an inspect. With anything else on, the map is a comparison and the
      // county is the subject again.
      const rollup = soleRollupLayer.value;
      if (rollup?.parent) {
        showPointsInCounty(rollup.parent, countyId);
        return;
      }
      emit("county-click", countyId);
    }
  });

  // Add zoom and rotation controls to the map in the bottom-right corner
  map.value!.addControl(new mapboxgl.NavigationControl(), "bottom-right");
  // DP-A9.5: the corner exists as of the line above, so this is the first
  // moment an inset can be applied — and the host may already have one set.
  applyControlInset();

  addTooltip();
});

onBeforeUnmount(() => {
  // A pane is opened and closed over and over; everything this canvas put on
  // the page goes with it, or the next one inherits a popup and a WebGL
  // context nobody owns.
  releaseRepaint?.();
  releaseRepaint = null;
  pointPopup?.remove();
  pointPopup = null;
  pointHandlersAttached.clear();
  // The shared state fill's listeners go with the map, but the context they
  // read is module-level to this instance and the next pane must not inherit
  // a layer's rows.
  stateChoroplethHandlers = null;
  stateChoroplethPopup = null;
  if (props.exposeHandle) {
    delete (window as unknown as { __bloMap?: mapboxgl.Map }).__bloMap;
  }
  map.value?.remove();
  map.value = null;
});

/**
 * The imperative surface a host needs on top of the two props: the chrome
 * around the public map drives its walkthrough, its deep links and its saved
 * views through these.
 */
defineExpose({
  /** The live map, for a host adding overlays of its own. */
  map,
  /** The same context `ready` emitted. */
  toolContext,
  /** True once the counties source and the choropleth are on the style. */
  countiesReady: layersLoaded,
  zoomToGeoId,
  fitToGeoIds,
  fitToBbox,
  inspectCounty,
  focusEntity,
  showLayer,
  ensurePublicLayerOn,
  ensurePublicLayerOff,
  toggleContaminationLayer,
  retryContaminationLayer,
  toggleContaminationLayers,
  setContaminationLayer,
  waitForStyle,
  waitForPointData,
  updateChoroplethVisibility,
  updateChoroplethColors,
});
</script>

<style scoped>
/* The canvas fills whatever box it is given — the public map's `.map-root`,
   or the chat page's pane. Position: relative so the loading overlay (which
   is absolute) belongs to the canvas and not to the host's layout. */
.map-canvas {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
}

/* Mapbox's container. Absolute so it cannot push the host's chrome around,
   and first in the DOM so every positioned sibling paints over it. */
.map-canvas-gl {
  position: absolute;
  inset: 0;
}

/* Mapbox GL JS popup styles. Global because Mapbox builds the popup DOM
   itself, outside any component's scope. Moved here with the tooltip and the
   point popups they style. */
:global(.mapboxgl-popup) {
  max-width: 400px;
  font:
    12px/20px "Helvetica Neue",
    Arial,
    Helvetica,
    sans-serif;
}

:global(.mapboxgl-popup-content) {
  padding: 10px;
  max-width: 300px;
  font-size: 12px;
  border-radius: 3px;
  color: black;
}

:global(.mapboxgl-popup-content strong) {
  color: black;
}

/* P5-24: internal point-layer popups (DOM-built in lib/internalFeatureLayers.ts) */
:global(.internal-point-popup) {
  color: #111;
  font-size: 13px;
  line-height: 1.35;
  max-width: 300px;
}

:global(.internal-point-popup .popup-title) {
  display: block;
  font-size: 14px;
  margin-bottom: 6px;
}

:global(.internal-point-popup .popup-fields) {
  margin: 0;
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 2px 10px;
}

:global(.internal-point-popup .popup-fields dt) {
  color: #6b6560;
  font-weight: 600;
}

:global(.internal-point-popup .popup-fields dd) {
  margin: 0;
  word-break: break-word;
}

:global(.internal-point-popup .popup-fields a) {
  color: #1f7a2e;
}

/* P7-9: a state's prose. Its own scroll, so a long permitting process does not
   push the record link off the bottom of the map, and a wider popup than the
   300 px a point's two-column list wants — `.popup-state` is the class the
   state popup is constructed with. */
:global(.mapboxgl-popup.popup-state .mapboxgl-popup-content) {
  max-width: 380px;
}

:global(.popup-state .internal-point-popup) {
  max-width: 360px;
}

:global(.internal-point-popup .popup-detail) {
  margin-top: 8px;
  max-height: 260px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

:global(.internal-point-popup .popup-detail h4) {
  margin: 8px 0 2px;
  font-size: 12px;
  color: #6b6560;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

:global(.internal-point-popup .popup-detail h4:first-child) {
  margin-top: 0;
}

:global(.internal-point-popup .popup-detail p) {
  margin: 0 0 6px;
  white-space: pre-line;
  word-break: break-word;
}

:global(.internal-point-popup .popup-detail a) {
  color: #1f7a2e;
}

:global(.internal-point-popup .popup-record) {
  display: inline-block;
  margin-top: 8px;
  font-weight: 600;
  color: #1f7a2e;
}

/* RU-3: the reverse link to the county view. A button that reads like the
   record link above it — the two are the same kind of offer. */
:global(.internal-point-popup .popup-rollup) {
  display: block;
  margin-top: 8px;
  padding: 0;
  font: inherit;
  font-weight: 600;
  color: #1f7a2e;
  background: none;
  border: none;
  cursor: pointer;
  text-align: left;
}

:global(.internal-point-popup .popup-rollup:hover) {
  text-decoration: underline;
}

:global(.internal-point-popup .popup-layer) {
  display: block;
  margin-top: 8px;
  color: #9a948e;
}
</style>

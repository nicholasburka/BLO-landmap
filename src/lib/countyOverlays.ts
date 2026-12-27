/**
 * The county outline layers a map draws on top of the choropleth (P6-10).
 *
 * Seven line layers, all on the `counties` source, all created hidden and
 * driven afterwards by `setFilter` / `visibility`:
 *
 *  - the hover outline, which `MapCanvas` owns (it is part of the choropleth's
 *    hover feedback);
 *  - the set and active outlines, which the public map's walkthrough drives
 *    (`Map.vue`);
 *  - the inspect halo and outline and the marked-places outline and its
 *    casing, which `MapCanvas` drives from its `selectedGeoId` and `outlined`
 *    props.
 *
 * They live here rather than in either component because the layers are map
 * plumbing with no state of their own, and because a canvas and the chrome
 * wrapped around it must agree on their ids and their paint without one
 * importing the other.
 *
 * Extracted verbatim from `Map.vue`'s `addWalkthroughOverlayLayers`.
 */

/** The little of a `mapboxgl.Map` this needs — also what makes it testable. */
export interface OverlayMapLike {
  getLayer: (id: string) => unknown
  addLayer: (layer: any) => void
}

/**
 * The basemap layer every county fill goes under: its first boundary line, or
 * failing that its first label. A fill with no `beforeId` lands on top of the
 * whole style, and city and state names were read through the county colours.
 */
export function fillAnchor(map: {
  getStyle: () => { layers?: readonly object[] } | null | undefined
}): string | undefined {
  const layers = (map.getStyle()?.layers ?? []) as readonly { id: string; type: string; "source-layer"?: string }[]
  return layers.find((l) => l["source-layer"] === "admin" || l.type === "symbol")?.id
}

export const SET_OUTLINE_LAYER = "walkthrough-set-outline";
export const ACTIVE_OUTLINE_LAYER = "walkthrough-active-outline";
export const HOVER_OUTLINE_LAYER = "county-hover-outline";
// The selected county: a crisp green outline in a light rim, so it reads over
// a green choropleth with the whole country in view, and a fill-opacity drop inside the polygon so the
// underlying Mapbox basemap detail (roads, towns, water) shows through.
export const INSPECT_HALO_LAYER = "inspect-halo";
export const INSPECT_OUTLINE_LAYER = "inspect-outline";
// Marked places: ink inside a light casing, so it reads over any choropleth
// colour, and by lightness alone for a reader who cannot tell the hues apart.
export const MARKED_CASING_LAYER = "marked-places-casing";
export const MARKED_OUTLINE_LAYER = "marked-places-outline";

/** These counties, as a layer filter. `match` looks a GEOID up; `in` would
 *  scan the whole list once per county. It refuses a repeat or an empty list. */
export function geoIdFilter(geoIds: readonly string[]): unknown[] {
  return ["match", ["get", "GEOID"], geoIds.length ? [...new Set(geoIds)] : ["__none__"], true, false];
}

/** How wide the selected county's two lines are. Round a marked county they
 *  widen past the mark's own, or it would cover them. */
export function selectedWidths(marked: boolean): { halo: unknown; outline: unknown } {
  const byZoom = (near: number, far: number) => ["interpolate", ["linear"], ["zoom"], 3, near, 8, far];
  return marked
    ? { halo: byZoom(12, 16), outline: byZoom(8, 12) }
    : { halo: byZoom(6, 7), outline: 3 };
}

/** Created once per style. Filters update reactively via watchers. */
export function addCountyOverlayLayers(map: OverlayMapLike): void {
  if (map.getLayer(SET_OUTLINE_LAYER)) return;

  // Set outline — all top-N counties get a medium ink-soft border.
  map.addLayer({
    id: SET_OUTLINE_LAYER,
    type: "line",
    source: "counties",
    paint: {
      "line-color": "#2a2a2a",
      "line-width": 1.2,
      "line-opacity": 0.85,
    },
    filter: ["==", ["get", "GEOID"], "__none__"],
    layout: { visibility: "none" },
  });

  // Active outline — single current county gets a heavy ink border on top.
  map.addLayer({
    id: ACTIVE_OUTLINE_LAYER,
    type: "line",
    source: "counties",
    paint: {
      "line-color": "#111111",
      "line-width": 2.8,
      "line-opacity": 1.0,
    },
    filter: ["==", ["get", "GEOID"], "__none__"],
    layout: { visibility: "none" },
  });

  // Phase 4f: hover outline — thin ink line on the county under the cursor.
  // Sits on top of fill but below the heavier active/set outlines.
  map.addLayer({
    id: HOVER_OUTLINE_LAYER,
    type: "line",
    source: "counties",
    paint: {
      "line-color": "#111111",
      "line-width": 1.5,
      "line-opacity": 0.6,
    },
    filter: ["==", ["get", "GEOID"], "__none__"],
    layout: { visibility: "none" },
  });

  // The selected county's light rim.
  map.addLayer({
    id: INSPECT_HALO_LAYER,
    type: "line",
    source: "counties",
    paint: {
      "line-color": "#ffffff",
      "line-width": selectedWidths(false).halo,
      "line-opacity": 0.9,
    },
    filter: ["==", ["get", "GEOID"], "__none__"],
    layout: { visibility: "none" },
  });

  // Inspect outline — crisp BLO-green border on the selected county.
  // Sits on top of every other line layer so it's never occluded.
  map.addLayer({
    id: INSPECT_OUTLINE_LAYER,
    type: "line",
    source: "counties",
    paint: {
      "line-color": "#1f7a2e",
      "line-width": selectedWidths(false).outline,
      "line-opacity": 1,
    },
    filter: ["==", ["get", "GEOID"], "__none__"],
    layout: { visibility: "none" },
  });

  // Marked places — last, so a marked county that is also the one being
  // selected still shows its mark, with the green outline around it.
  for (const [id, color, near, far] of [
    [MARKED_CASING_LAYER, "#ffffff", 4, 7],
    [MARKED_OUTLINE_LAYER, "#111111", 2, 3.5],
  ] as const) {
    map.addLayer({
      id,
      type: "line",
      source: "counties",
      paint: {
        "line-color": color,
        "line-width": ["interpolate", ["linear"], ["zoom"], 3, near, 8, far],
      },
      filter: geoIdFilter([]),
      layout: { visibility: "none", "line-join": "round" },
    });
  }
}

// Application mode flags
export const DEV_MODE_DEMOGRAPHICS_ONLY = false
export const DEBUG = import.meta.env.DEV // console logs in dev builds only

// API Configuration
export const MAPBOX_ACCESS_TOKEN = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN

// Data file paths
//
// P5-90: the map no longer fetches the raw per-category CSVs. They are build
// inputs now — `scripts/build-datasets.mjs` (`SOURCE_FILES`) folds them into
// one content-hashed county file and writes the URLs the app imports into
// `src/config/datasetsManifest.generated.json`. Add a new dataset there, not
// here.

// Map configuration
export const MAP_CONFIG = {
  // Centered on the geographic center of the contiguous US
  DEFAULT_CENTER: [-98.5795, 39.8283] as [number, number],
  // Phase 4d cleanup: tighten initial framing so the user sees the CONUS,
  // not an oceans-and-Greenland world view.
  DEFAULT_ZOOM: 3.5,
  /** The contiguous US, for a map too small to hold it at the zoom above. */
  HOME_BOUNDS: [-124.8, 24.4, -66.9, 49.4] as [number, number, number, number],
  GEOCODER_COUNTRIES: 'us',
} as const

// Debug logging helper
export const debugLog = (...args: any[]) => {
  if (DEBUG) {
    console.log(...args)
  }
}

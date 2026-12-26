/**
 * Fixture library for the screenshot harness.
 *
 * Shapes follow the server's own answers: `setRow` and the detail route in
 * `server/src/routes/workingSets.ts`, `resolveDerivedColumn` in
 * `workingSetColumns.ts`, `InternalLayerManifestEntry` in `internalLayers.ts`,
 * `CatalogEntry` in `src/lib/libraryCatalog.ts`.
 *
 * THE HELD LAYERS' NUMBERS ARE INVENTED (a seeded hash of the GEOID), and so
 * is the index computed from them. County names and every public layer are
 * real: the client reads those from its own built files.
 */
import { readFileSync } from 'node:fs'

export const USER = { username: 'maria', role: 'internal', csrfToken: 'screens-csrf' }
export const SET_SLUG = 'infrastructure-access'
/** Shelby TN, Hinds MS, Dougherty GA. */
export const SHORTLIST = ['47157', '28049', '13095']
export const COMPARE_LAYERS = ['combined_scores_v2', 'pct_Black', 'median_home_value', 'life_expectancy']

const STAMP = '2026-12-18T15:20:00.000Z'

const geoIds = JSON.parse(
  readFileSync(new URL('../../public/datasets/geographic/counties.geojson', import.meta.url), 'utf8'),
)
  .features.map(f => f.properties.GEOID)
  // The 50 states and DC.
  .filter(id => Number(id.slice(0, 2)) <= 56)
  .sort()

/** Stable 0-1 number per county and layer, so before and after runs match. */
function unit(key) {
  let h = 2166136261
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  h = Math.imul(h ^ (h >>> 15), 2246822507)
  h ^= h >>> 13
  return (h >>> 0) / 4294967296
}

const HELD = [
  {
    slug: 'broadband-availability-county',
    title: 'Broadband availability by county',
    layerName: 'Homes with broadband available',
    organization: 'fcc', organizationLabel: 'FCC',
    direction: 'higher_better', year: 2025, topic: 'infrastructure',
    low: 38, high: 99.5, skew: 0.5, gap: 0,
  },
  {
    slug: 'home-energy-burden-county',
    title: 'Home energy burden by county',
    layerName: 'Income spent on home energy',
    organization: 'doe', organizationLabel: 'Department of Energy',
    direction: 'lower_better', year: 2024, topic: 'infrastructure',
    low: 1.4, high: 11.5, skew: 1.6, gap: 0.02,
  },
  {
    slug: 'hospital-access-county',
    title: 'Hospital access by county',
    layerName: 'Residents within 30 minutes of a hospital',
    organization: 'hrsa', organizationLabel: 'HRSA',
    direction: 'higher_better', year: 2025, topic: 'health',
    low: 12, high: 100, skew: 0.6, gap: 0.04,
  },
]

const round1 = n => Math.round(n * 10) / 10

function valuesOf(held) {
  const out = {}
  for (const id of geoIds) {
    if (unit(`gap:${held.slug}:${id}`) < held.gap) continue
    out[id] = round1(held.low + (held.high - held.low) * unit(`${held.slug}:${id}`) ** held.skew)
  }
  return out
}

const rangeOf = values => {
  const all = Object.values(values)
  return { min: Math.min(...all), max: Math.max(...all) }
}

const heldValues = Object.fromEntries(HELD.map(h => [h.slug, valuesOf(h)]))

const COLUMN_ID = 'access-index'
const COLUMN_LABEL = 'Infrastructure access index'
const TERMS = [
  { layer: 'internal-broadband-availability-county', weight: 5, direction: 'higher_better' },
  { layer: 'internal-hospital-access-county', weight: 3, direction: 'higher_better' },
  { layer: 'internal-home-energy-burden-county', weight: 2, direction: 'lower_better' },
]

/** `computeComposite` in server/src/services/composite.ts, default rule: a
 *  missing term scores zero. */
const indexValues = (() => {
  const total = TERMS.reduce((sum, t) => sum + t.weight, 0)
  const out = {}
  for (const id of geoIds) {
    let weighted = 0
    let present = 0
    for (const t of TERMS) {
      const values = heldValues[t.layer.replace('internal-', '')]
      if (values[id] === undefined) continue
      const { min, max } = (t.span ??= rangeOf(values))
      const n = (values[id] - min) / (max - min)
      weighted += (t.direction === 'lower_better' ? 1 - n : n) * t.weight
      present += 1
    }
    if (present) out[id] = round1((weighted / total) * 100)
  }
  return out
})()

const METHOD =
  'Weighted average of 3 layers, each scaled 0-100 over the counties it covers: ' +
  'Homes with broadband available ×5, Residents within 30 minutes of a hospital ×3, ' +
  'Income spent on home energy ×2 (lower is better).'

const blankLayer = {
  color: null, popupFields: [], detailFields: [], width: null, bbox: null, updatedAt: STAMP,
}

const manifest = [
  ...HELD.map(h => ({
    ...blankLayer,
    id: `internal-${h.slug}`,
    slug: h.slug,
    geometry: 'county',
    name: h.layerName,
    valueKey: 'value',
    dataType: 'percent',
    unit: '%',
    direction: h.direction,
    range: rangeOf(heldValues[h.slug]),
    description: `${h.layerName}, by county.`,
    source: h.organizationLabel,
    organization: h.organization,
    organizationLabel: h.organizationLabel,
    year: h.year,
    dates: { covers: String(h.year) },
    file: `${h.slug}.csv`,
    topic: h.topic,
  })),
  {
    ...blankLayer,
    id: `internal-${SET_SLUG}~${COLUMN_ID}`,
    slug: `${SET_SLUG}~${COLUMN_ID}`,
    geometry: 'county',
    name: COLUMN_LABEL,
    valueKey: COLUMN_ID,
    dataType: 'index',
    unit: '',
    direction: 'higher_better',
    range: { min: 0, max: 100 },
    description: METHOD,
    source: 'Derived from Infrastructure access',
    organization: '',
    organizationLabel: '',
    year: '2026',
    dates: { published: '2026-12-18' },
    file: null,
    origin: 'working-set',
    topic: 'composite',
  },
]

function layerPayload(slug) {
  const values = slug === `${SET_SLUG}~${COLUMN_ID}` ? indexValues : heldValues[slug]
  if (!values) return null
  return {
    id: `internal-${slug}`,
    slug,
    geometry: 'county',
    values,
    count: Object.keys(values).length,
    range: slug.includes('~') ? { min: 0, max: 100 } : rangeOf(values),
  }
}

const catalog = HELD.map(h => ({
  slug: h.slug,
  kind: 'dataset',
  title: h.title,
  category: h.topic,
  status: 'published',
  tags: [h.topic],
  meta: { title: h.title, status: 'published', category: h.topic },
  files: [],
  bytes: 184_000,
  readiness: { as: 'dataset', placeReport: 'never', notes: [] },
  organization: h.organization,
  organizationLabel: h.organizationLabel,
  shape: 'statistics',
  shapeLabel: 'Statistics',
  updatedAt: STAMP,
}))

/** A set as the fake API keeps it; `fakeApi.mjs` turns it into rows. */
const set = {
  slug: SET_SLUG,
  name: 'Infrastructure access',
  purpose: 'Where broadband, hospitals and affordable power are already in place, and where they are not.',
  whatItAnswers: 'Which counties have the basics a land project depends on?',
  status: 'published',
  owner: 'maria',
  ownerId: 1,
  datasets: HELD.map(h => h.slug),
  layers: [...HELD.map(h => `internal-${h.slug}`), 'median_home_value'],
  sites: null,
  savedBy: 'maria',
  savedAt: '2026-12-11T14:05:00.000Z',
  updatedAt: STAMP,
  columns: [
    {
      id: COLUMN_ID,
      label: COLUMN_LABEL,
      unit: 'index',
      method: METHOD,
      computedAt: STAMP,
      values: indexValues,
      rows: Object.keys(indexValues).length,
      storedAt: 'manifest',
      type: 'composite',
      by: 'maria',
      freshness: 'fresh',
      staleNote: '',
      inputs: TERMS.map(t => ({ slug: t.layer.replace('internal-', ''), role: 'term', verdict: 'fresh', reason: '' })),
      rerun: { type: 'composite', terms: TERMS.map(({ layer, weight, direction }) => ({ layer, weight, direction })) },
      layerId: `internal-${SET_SLUG}~${COLUMN_ID}`,
    },
  ],
}

/** A fresh copy each call: every screen starts from the same library. */
export function library() {
  return structuredClone({ sets: [set], catalog, manifest, views: [], prefs: { currentSet: SET_SLUG }, scratch: {} })
}
export { layerPayload }

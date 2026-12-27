/**
 * One layer, as a ROW can draw it (DW-5).
 *
 * Four shapes reach a layer list and every one of them is a different object:
 * a `LayerDefinition` (the registry — public layers and, after login, the
 * internal county layers), an `InternalFeatureLayer` (the drawn geometries:
 * points, lines, states), a public config layer (`DEMOGRAPHIC_LAYERS` and
 * friends, which carry an id and a name and nothing a reader needs), and the
 * five EPA site layers. `LayerControls` and `SetLayerList` had each grown
 * their own row markup per shape — twelve hand-written blocks in one file,
 * four in the other, and **neither rendered the year**.
 *
 * So the lists stop switching on the shape. This module flattens all four
 * into one `RowLayer`, `LayerRow.vue` draws exactly that, and a row gains a
 * field (the year, today) in one place rather than in sixteen.
 *
 * ## Why three date fields
 *
 * `year` is the number to sort or filter by (DW-9's Covers facet), `when` is
 * the sentence a reader reads ("Data from 2022", "As of November 2026") and
 * `whenShort` is the same fact in the fewest words ("2022", "Nov 2026") for a
 * row in a 288px pane. That is `LensLegend`'s own split — it has shown the
 * full sentence over a gradient and the short form in a breakdown row since
 * P7-10 — and the reason is that "Data from" is worth five characters of a
 * wide row and not worth a third of a narrow one.
 *
 * `dataDates.ts` decides the words; nothing here formats a date itself.
 *
 * ## Imports nothing that fetches
 *
 * `LayerControls` ships in the PUBLIC map bundle, so this module takes
 * `InternalFeatureLayer` as a type only and reads no internal-layer loader.
 * Every internal name still arrives from the fetched manifest, which is the
 * bundle-leak gate's rule (P5-5).
 */
import type { LayerDefinition } from '@/config/layerRegistry'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import type { InternalFeatureLayer } from '@/lib/internalLayers'
import type { DataDates } from '@/lib/dataDates'
import { coversEndYear, coversLabel, dataDateLabel, layerDatesOf, publishedLabel } from '@/lib/dataDates'

/**
 * What this layer IS, which is what decides the swatch's shape and whether
 * the row can carry a weight.
 *
 * `scored` is a CHOROPLETH — a county layer, or a shaded state layer (Nick,
 * 2026-12-08) — which is a gradient and so carries no swatch colour; the
 * `geometry` field beside it says which geography. `point`/`line`/`state` are
 * the drawn geometries, so `state` is a kind for a popup-only state layer and
 * a `geometry` for a shaded one; `site` is one of the EPA site overlays,
 * which draw as dots and score in nothing.
 */
export type RowLayerKind = 'scored' | 'point' | 'line' | 'state' | 'site'

/** A layer flattened to what a row draws. Everything optional is a field a
 *  row simply leaves out when the layer does not have it — an untagged layer
 *  is not a defect (P6-19). */
export interface RowLayer {
  id: string
  name: string
  /** The one-word shape, as the lists have always printed it: "county",
   *  "point", "line", "state". '' or absent prints nothing. */
  geometry?: string
  /** The four-digit year to sort by — a period's END year, so 2019-2023
   *  sorts as 2023. Null when the layer says nothing readable. */
  year?: number | null
  /** The sentence: "Data from 2022" / "As of November 2026" (`coversLabel`). */
  when?: string | null
  /** The same date in the fewest words: "2022" / "Nov 2026". */
  whenShort?: string | null
  description?: string
  source?: string
  /** The swatch's colour. ABSENT means no swatch: a scored choropleth is a
   *  gradient and one flat square would misdescribe it. */
  color?: string
  /** The layer's own page, when it has one. */
  aboutHref?: string
  /** Its table. */
  dataHref?: string
  kind: RowLayerKind
}

/**
 * Mirrors `INTERNAL_LAYER_ID_PREFIX`, deliberately duplicated: importing
 * `internalLayers.ts` for one string would pull the authenticated loader
 * (and `stateGeometry`) into the public map's bundle through `LayerControls`.
 */
const INTERNAL_PREFIX = 'internal-'

/**
 * The BLO composite's methodology page.
 *
 * `layerConfig.tip()` used to append "See methodology, weights, and
 * disclaimer" to this one layer's tooltip — the path a navigation audit
 * flagged as hidden — and the tooltip is now the row's Details disclosure.
 * The link survives as the row's About link, which is the same promise in the
 * vocabulary the rest of the row speaks. The only public layer with a page of
 * its own: the other 25 are a source's table, not ours.
 */
const PUBLIC_ABOUT_HREFS: Record<string, string> = {
  combined_scores_v2: '/about',
}

/** The three date fields, from anything that carries a `year` or a `dates`
 *  block — the one place `coversLabel` and `dataDateLabel` are called for a
 *  row. `covers` first, then `published`: for a list nobody has refreshed
 *  since 2019 the release date is exactly the fact worth showing. */
export function rowDatesOf(layer: { year?: number | string; dates?: DataDates | null }): {
  year: number | null
  when: string
  whenShort: string
} {
  const dates = layerDatesOf(layer)
  const stamp = dates.covers || dates.published
  return {
    // DW-9's own reading of a year, so a row and the Datasets browser's
    // Covers facet can never disagree about which year a period is.
    year: coversEndYear(stamp),
    when: coversLabel(dates.covers) || publishedLabel(dates.published),
    whenShort: dataDateLabel(stamp),
  }
}

/**
 * A registry definition as a row — the internal county layers after login
 * and the 26 public ones, which are the same shape and differ only in having
 * a page of their own.
 *
 * `color` is left out on purpose: a scored layer is drawn as a gradient, and
 * `toLayerDefinition` gives every internal definition the same `#37b34a`, so
 * a swatch here would be one colour saying nothing about four layers.
 */
export function toRowLayer(def: LayerDefinition): RowLayer {
  // A working-set composite is a COLUMN OF A SET, not of a library dataset:
  // `/library/<set>~<column>` is no entry, and a row must not offer a link
  // that 404s. It carries `origin: 'working-set'` and no `parent` (DW-1), and
  // its `source` already names the set it was derived from in words — so it
  // says where it came from without anything here guessing a slug out of an
  // id, which is the habit DW-1 exists to end.
  const internal = def.category === 'internal' && def.origin !== 'working-set'
  // A MEASURE's About page is its DATASET's: the library has an entry per
  // dataset, and a measure is one of its columns (DW-1's `parent`).
  const slug = internal ? (def.parent ? def.parent.replace(INTERNAL_PREFIX, '') : def.dataKey) : ''
  return {
    id: def.id,
    name: def.name,
    // The layer's own geography, which for a shaded state layer is `state`
    // (Nick, 2026-12-08). Absent has always meant county, and every public
    // definition leaves it absent.
    geometry: def.geometry ?? 'county',
    ...rowDatesOf(def),
    // What a blank or a 0 means in this layer goes with what the layer is:
    // a reader deciding whether to trust a low number needs both at once.
    description: [def.description, def.missing?.note].filter(Boolean).join(' '),
    source: def.source,
    aboutHref: internal ? `/library/${slug}` : PUBLIC_ABOUT_HREFS[def.id],
    dataHref: internal ? `/library/${slug}?tab=data` : undefined,
    kind: 'scored',
  }
}

/** A drawn-geometry layer as a row: its own colour, its own shape, its own
 *  page. Points, lines and states score in nothing, so no row built here
 *  ever carries a weight. */
export function toFeatureRowLayer(layer: InternalFeatureLayer): RowLayer {
  return {
    id: layer.id,
    name: layer.name,
    geometry: layer.geometry,
    ...rowDatesOf(layer),
    description: layer.description,
    source: layer.source,
    color: layer.color ?? undefined,
    aboutHref: `/library/${layer.slug}`,
    dataHref: `/library/${layer.slug}?tab=data`,
    kind: layer.geometry,
  }
}

/**
 * A row for a layer named by id — a public config entry (`DEMOGRAPHIC_LAYERS`
 * carries an id and a name and nothing a reader needs) or a set that names a
 * layer by id alone.
 *
 * `name` overrides the registry's, because a list that already prints its own
 * label for a layer must not start printing a different one. Null when the
 * registry has never heard of the id: a caller that knows the difference
 * between "not a layer we have" and "a layer with no row" needs to be able to
 * tell (P6-23).
 */
export function toRegistryRowLayer(id: string, name?: string): RowLayer | null {
  const def = LAYER_REGISTRY[id]
  if (!def) return null
  return { ...toRowLayer(def), name: name ?? def.name }
}

/**
 * One of the EPA site overlays (`SITE_LAYERS`), whose `tooltip` is already a
 * sentence with its publisher in it — so it becomes the row's description
 * whole rather than being split into two fields that would print "(EPA)
 * EPA".
 *
 * No geometry word: five layers that all draw as dots gain nothing from
 * reading "point" five times, and the swatch says it.
 */
export function toSiteRowLayer(layer: { id: string; name: string; color?: string; tooltip?: string }): RowLayer {
  return {
    id: layer.id,
    name: layer.name,
    description: layer.tooltip,
    color: layer.color,
    kind: 'site',
  }
}

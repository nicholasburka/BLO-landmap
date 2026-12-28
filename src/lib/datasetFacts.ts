/**
 * What a dataset's Overview says before anything else: when, who, where, and
 * the numbers in it. Read off the entry and the layer manifest the page
 * already has; a fact nobody recorded is left out, never guessed.
 */
import { coverageLabelOf, datesOf, organizationLabelOf, type CatalogEntry } from '@/lib/libraryCatalog'
import { dataDateLabel } from '@/lib/dataDates'
import { toLayerDefinition, type InternalLayerManifestEntry } from '@/lib/internalLayers'
import { dataTypeLabel, directionLabel } from '@/lib/publicLayers'

export interface DatasetFact {
  id: string
  label: string
  value: string
  href?: string
}

export interface DatasetMeasure {
  id: string
  name: string
  description: string
  unit: string
  range: string
  direction: string
  /** What a blank or a 0 means, when the layer says. */
  note: string
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const URL_IN = /https?:\/\/[^\s)>\]"']+/i

/** The address the data came from, wherever the manifest wrote one down. */
export function sourceLinkOf(entry: Pick<CatalogEntry, 'meta'>): string {
  const { meta } = entry
  const lineage = typeof meta.lineage === 'string' ? [meta.lineage] : Object.values(asRecord(meta.lineage) ?? {})
  for (const value of [meta.sourceUrl, meta.url, meta.homepage, meta.source, ...lineage]) {
    const found = typeof value === 'string' ? URL_IN.exec(value) : null
    if (found) return found[0].replace(/[.,;]+$/, '')
  }
  return ''
}

export function datasetFacts(entry: CatalogEntry): DatasetFact[] {
  const dates = datesOf(entry)
  const link = sourceLinkOf(entry)
  const facts: DatasetFact[] = [
    { id: 'covers', label: 'Period covered', value: dataDateLabel(dates.covers) },
    { id: 'coverage', label: 'Area covered', value: coverageLabelOf(entry) },
    { id: 'publisher', label: 'Publisher', value: organizationLabelOf(entry) },
    { id: 'published', label: 'Released', value: dataDateLabel(dates.published) },
    { id: 'fetched', label: 'Copied into our archive', value: dataDateLabel(dates.fetched) },
    { id: 'link', label: 'Source', value: link.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), href: link },
  ]
  return facts.filter(fact => fact.value)
}

/** The note a layer block declares for one of its columns (`missing.note`). */
function missingNoteOf(entry: Pick<CatalogEntry, 'meta'>, valueKey: string | null | undefined, primary: boolean): string {
  const layer = asRecord(entry.meta.layer)
  const lists = [layer?.measures, entry.meta.measures].filter(Array.isArray).flat() as unknown[]
  const block = primary ? layer : asRecord(lists.find(item => asRecord(item)?.valueKey === valueKey))
  const note = asRecord(block?.missing)?.note
  return typeof note === 'string' ? note.trim() : ''
}

/**
 * The dataset's own numbers: its main layer, then the other measures and the
 * per-county counts that hang off it. A layer drawn as points or lines has no
 * number of its own, so only what is counted from it is listed.
 */
export function datasetMeasures(entry: CatalogEntry, manifest: InternalLayerManifestEntry[]): DatasetMeasure[] {
  const primaryId = `internal-${entry.slug}`
  return manifest
    .filter(layer => (layer.id === primaryId && !!layer.valueKey) || layer.parent === primaryId)
    .map(layer => {
      const def = toLayerDefinition(layer)
      return {
        id: layer.id,
        name: layer.name,
        description: layer.description,
        unit: layer.unit === '%' ? 'percent' : layer.unit || dataTypeLabel(layer.dataType),
        range: layer.range ? `${def.formatValue(layer.range.min)} to ${def.formatValue(layer.range.max)}` : '',
        direction: directionLabel(layer.direction),
        note: missingNoteOf(entry, layer.valueKey, layer.id === primaryId),
      }
    })
}

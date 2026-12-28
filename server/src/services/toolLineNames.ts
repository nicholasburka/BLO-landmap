import { getCatalogEntry } from './libraryCatalog.js'
import { listInternalLayers } from './internalLayers.js'
import { PUBLIC_LAYERS } from './mcpTools.js'

/**
 * The names behind the ids in a chat's tool lines.
 *
 * `toolSummary` is pure and sees only the arguments, so a line said *Read
 * “internal-regulated-sites-county” for 2 counties*. A reader knows that layer
 * by its name. This puts the name in the line and hands the id back beside it
 * (`ref`), for the hover.
 *
 * Reader-facing text only: the model reads the tool's result, never this. A
 * name that cannot be found leaves the line as it was; a line is never a
 * reason to fail a turn.
 */

type Kind = 'entry' | 'layer'

/** Which argument of each tool is an id its line quotes, and what it names. */
const QUOTED_ID: Record<string, { arg: string; kind: Kind }> = {
  get_entry: { arg: 'slug', kind: 'entry' },
  read_page: { arg: 'slug', kind: 'entry' },
  read_document: { arg: 'slug', kind: 'entry' },
  query_dataset: { arg: 'slug', kind: 'entry' },
  get_view: { arg: 'slug', kind: 'entry' },
  append_to_page: { arg: 'slug', kind: 'entry' },
  update_page: { arg: 'slug', kind: 'entry' },
  fetch_for_place: { arg: 'source', kind: 'entry' },
  list_place_slices: { arg: 'source', kind: 'entry' },
  get_layer: { arg: 'id', kind: 'layer' },
  county_values: { arg: 'layerId', kind: 'layer' },
  show_layer: { arg: 'layerId', kind: 'layer' },
  build_index: { arg: 'workingSet', kind: 'entry' },
  measure_proximity: { arg: 'workingSet', kind: 'entry' },
  rename_column: { arg: 'workingSet', kind: 'entry' },
  remove_column: { arg: 'workingSet', kind: 'entry' },
}

export interface NamedLine {
  summary: string
  /** The id the name replaced. Absent when nothing was replaced. */
  ref?: string
}

/** One turn's, or one thread's, lookups: the layer list is read once. */
export interface LineNames {
  name(kind: Kind, id: string): Promise<string>
}

export function lineNames(): LineNames {
  const known = new Map<string, Promise<string>>()
  let layers: Promise<Map<string, string>> | null = null
  const heldLayers = () =>
    (layers ??= listInternalLayers()
      .then(list => new Map(list.map(layer => [layer.id, layer.name] as const)))
      .catch(() => new Map<string, string>()))
  const find = async (kind: Kind, id: string): Promise<string> => {
    if (kind === 'entry') return (await getCatalogEntry(id))?.title ?? ''
    return PUBLIC_LAYERS.find(layer => layer.id === id)?.name ?? (await heldLayers()).get(id) ?? ''
  }
  return {
    name(kind, id) {
      const key = `${kind}:${id}`
      let hit = known.get(key)
      if (!hit) {
        hit = find(kind, id).then(name => name.trim()).catch(() => '')
        known.set(key, hit)
      }
      return hit
    },
  }
}

/** Long enough for a title, short enough for one line. */
const clip = (text: string) => (text.length > 80 ? `${text.slice(0, 79).replace(/\s+\S*$/, '')}…` : text)

async function rename(names: LineNames, kind: Kind, id: string, summary: string): Promise<NamedLine> {
  const quoted = `“${id}”`
  if (!summary.includes(quoted)) return { summary }
  const name = await names.name(kind, id)
  if (!name || name === id) return { summary }
  // The last one: `read_document` quotes a file name before it.
  const at = summary.lastIndexOf(quoted)
  return { summary: `${summary.slice(0, at)}“${clip(name)}”${summary.slice(at + quoted.length)}`, ref: id }
}

/** A line being written, with the arguments still in hand. */
export async function namedLine(
  names: LineNames,
  tool: string,
  args: Record<string, unknown>,
  summary: string,
): Promise<NamedLine> {
  const rule = QUOTED_ID[tool]
  const id = rule ? args[rule.arg] : undefined
  return typeof id === 'string' && id.trim() ? rename(names, rule.kind, id.trim(), summary) : { summary }
}

/**
 * The same for lines stored before they carried names, so a conversation
 * reopened from last week reads like today's. A read's arguments are not
 * stored, so the id is the quoted word itself; anything that is not shaped
 * like an id is left alone.
 */
export async function namedCalls<T extends { tool: string; summary: string; ref?: string }>(
  calls: readonly T[],
  names: LineNames = lineNames(),
): Promise<T[]> {
  return Promise.all(
    calls.map(async call => {
      const rule = call.ref ? undefined : QUOTED_ID[call.tool]
      if (!rule) return call
      const id = [...call.summary.matchAll(/“([^”]+)”/g)].map(m => m[1]).filter(word => /^[\w~.-]+$/.test(word)).pop()
      return id ? { ...call, ...(await rename(names, rule.kind, id, call.summary)) } : call
    }),
  )
}

import {
  DERIVED_LAYER_SEPARATOR,
  isShadedLayerEntry,
  type InternalLayerManifestEntry,
} from '../services/internalLayers.js'
import { topicLabel } from '../services/taxonomy.js'

/**
 * P5-26: internal layers rendered into the LLM prompts — only for requests
 * that carry a valid internal session (the anonymous public prompt never
 * mentions them). The SHADED layers — county, and a state layer with a
 * `valueKey` (Nick, 2026-12-08) — join `set_query_state` like public layers;
 * point, line and popup-only state layers can't be scored, so the model shows
 * them with `show_layer`.
 *
 * Everything here lands in the SYSTEM prompt. The manifest comes from our
 * own catalog (manifest fields validated at reindex), but names and
 * descriptions are still author-supplied text, so they are clipped and
 * stripped of backticks/newlines before rendering.
 *
 * RF-4: one line per DATASET, not per id. Two thirds of the held ids are
 * measures and roll-ups of a dataset already listed, so they fold into its
 * line as bare `~column` ids. What a measure means (its name, unit, range)
 * is `list_layers` and `get_layer`'s to say.
 */

const NAME_MAX = 80
const DESC_MAX = 240
const UNIT_MAX = 20

function clean(text: unknown, max: number): string {
  return String(text ?? '').replace(/[`\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function internalCountyIds(layers: InternalLayerManifestEntry[]): Set<string> {
  return new Set(layers.filter(isShadedLayerEntry).map(l => l.id))
}

/** `~per_10k` for `internal-hospitals~per_10k`: a folded id with its parent's
 *  id, which opens the same line, taken off. */
function shortId(entry: InternalLayerManifestEntry, parentId: string): string {
  const prefix = `${parentId}${DERIVED_LAYER_SEPARATOR}`
  return entry.id.startsWith(prefix) ? entry.id.slice(parentId.length) : entry.id
}

/** What a dataset's line says about the layers folded into it. */
function foldedInto(parentId: string, children: InternalLayerManifestEntry[]): string {
  const ids = (entries: InternalLayerManifestEntry[]) => entries.map(l => shortId(l, parentId)).join(', ')
  const measures = children.filter(l => l.origin !== 'rollup')
  const rollups = children.filter(l => l.origin === 'rollup')
  return [
    measures.length ? ` · +${measures.length} ${measures.length === 1 ? 'measure' : 'measures'}: ${ids(measures)}` : '',
    rollups.length ? ` · by county: ${ids(rollups)}` : '',
  ].join('')
}

export interface InternalLayersContextOptions {
  /** False for a surface with no `list_layers` tool (the public map for a
   *  logged-out reader): naming a tool the model was not given invites it to call one
   *  that does not exist. */
  listLayersTool?: boolean
}

export function renderInternalLayersContext(
  layers: InternalLayerManifestEntry[],
  options: InternalLayersContextOptions = {},
): string {
  if (!layers.length) return ''
  // A measure whose parent is not in the manifest, and a working-set
  // composite (which has none), keep a line of their own.
  const present = new Set(layers.map(l => l.id))
  const childrenOf = new Map<string, InternalLayerManifestEntry[]>()
  const listed: InternalLayerManifestEntry[] = []
  for (const l of layers) {
    if (!l.parent || !present.has(l.parent)) {
      listed.push(l)
      continue
    }
    const siblings = childrenOf.get(l.parent)
    if (siblings) siblings.push(l)
    else childrenOf.set(l.parent, [l])
  }

  const lines: string[] = [
    '',
    '## Internal data layers (available in this session only)',
    '',
    'The user is a logged-in team member, so these internal layers are available in addition to the public ones. Use the exact ids.',
    '- County layers work in `set_query_state` exactly like public layers (weights, directions, filters).',
    '- A shaded state layer is one number per state: `set_query_state` draws it, but it cannot be weighed into a county score.',
    '- Point, line and popup-only state layers cannot be scored or filtered; when the user wants to see them, call `show_layer` with the id.',
    '- One line per dataset. A `~column` at the end of a line is another layer from the same dataset: its full id is the line’s id with `~column` straight after it. The ones after "measures" have the line’s geometry; the ones after "by county" are county layers, counted from the points or lines.',
    ...(options.listLayersTool === false
      ? []
      : ['- `list_layers(topic=…)` shows the rest: one subject’s layers with their units, ranges and dates. `get_layer` names a dataset’s measures.']),
    '',
  ]
  for (const l of listed) {
    const name = clean(l.name, NAME_MAX) || l.id
    const desc = clean(l.description, DESC_MAX)
    // DP-C1: the subject, when the manifest names one — one word, so the
    // model can tell "this is Water" from "this is Housing" without opening
    // the entry.
    const topic = l.topic ? ` · Topic: ${topicLabel(l.topic)}` : ''
    const folded = foldedInto(l.id, childrenOf.get(l.id) ?? [])
    if (isShadedLayerEntry(l)) {
      const range = l.range ? `${l.range.min}–${l.range.max}` : 'data-derived'
      // Every free-text manifest field that reaches the prompt goes through
      // clean(); id/dataType/direction are slug- or enum-constrained upstream.
      const unit = clean(l.unit, UNIT_MAX) || 'n/a'
      lines.push(`- **${name}** (id: \`${l.id}\`) — ${l.geometry} layer${topic} · Type: ${l.dataType} · Unit: ${unit} · Direction: ${l.direction} · Range: ${range}${desc ? ` · ${desc}` : ''}${folded}`)
    } else {
      lines.push(`- **${name}** (id: \`${l.id}\`) — ${l.geometry} layer (show with show_layer)${topic}${desc ? ` · ${desc}` : ''}${folded}`)
    }
  }
  return lines.join('\n')
}

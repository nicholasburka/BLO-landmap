/**
 * What a Lens header is told, derived once (DW-5).
 *
 * `LensHeader` is prop-only and always has been, which is why it can hang
 * over a pane as easily as over the public map. The two computeds that FEED
 * it, though, lived in `Map.vue` — so a second host could mount the component
 * and still not say the same things with it. These are those two, lifted
 * unchanged: `Map.vue` calls them now, and so does `PaneLens`.
 *
 * Pure functions over ids. No refs, no state, no fetch — a header is a
 * reading of a selection, not a thing that owns one.
 */
import { LAYER_REGISTRY } from '@/config/layerRegistry'

/** One chip describing a scored layer, as `LensHeader` takes them. */
export interface ScoringChip {
  id: string
  name: string
  arrow: string
  directionClass: string
}

/** The registry's name for a layer, or the id when nothing knows better. */
function registryName(id: string): string {
  return LAYER_REGISTRY[id]?.name ?? id
}

/**
 * The active scoring query as chips.
 *
 * `nameOf` exists for one reason: a pane holds the internal manifest it
 * fetched and may be naming a layer the registry has not been handed (a
 * second map in a page registers for itself, P6-10). The default is the
 * registry, which is what the public map has always used.
 */
export function scoringChipsOf(
  ids: string[],
  directions: Record<string, string>,
  nameOf: (id: string) => string = registryName,
): ScoringChip[] {
  return ids.map(id => {
    const direction = directions[id] ?? LAYER_REGISTRY[id]?.direction ?? 'higher_better'
    return {
      id,
      name: nameOf(id),
      arrow: direction === 'lower_better' ? '↓' : '↑',
      directionClass: direction === 'lower_better' ? 'dir-lower' : 'dir-higher',
    }
  })
}

/**
 * MW-4: the overlay layers that are on, by name, so a headline names what the
 * reader asked for.
 *
 * A drawn layer takes part in no scoring query, so a header that decided from
 * scored county layers alone read "Showing BLO Livability Index" over a map
 * whose whole subject was the points. Order follows the SELECTION, not the
 * manifest: the reader switched them on in some order and that is the order
 * they are named in. A selected id the host has no definition for is dropped
 * rather than named as an id.
 */
export function pointLayerNamesOf(
  selected: string[],
  definitions: { id: string; name: string }[],
): string[] {
  return selected
    .map(id => definitions.find(l => l.id === id)?.name)
    .filter((name): name is string => !!name)
}

/**
 * Several scored layers as one title: "Fixed broadband + Fiber availability",
 * and past two, "… + 3 more". A trailing "(FCC BDC)" is the catalog talking and
 * goes, unless it is all that tells two of them apart.
 */
export function scoredTitle(names: string[]): string {
  const short = names.map(name => name.replace(/\s*\([^)]*\)\s*$/, '') || name)
  const [first, second, ...rest] = new Set(short).size === names.length ? short : names
  return [first, second, ...(rest.length ? [`${rest.length} more`] : [])].filter(Boolean).join(' + ')
}

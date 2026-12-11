/**
 * The map you were in the middle of (DP-B4).
 *
 * ONE auto-saved document per profile per surface — `map` for the public
 * front page, `pane` for a library pane — overwritten in place. That is the
 * whole of the storage story: nothing accumulates, so nothing has to be
 * combed or expired, which is the same decision that let drafts live forever
 * (Nick, 2026-12-11).
 *
 * ## What it is for
 *
 * A reader turns on three layers, weighs two of them, closes the tab, and
 * comes back. Before this, that was gone — and the only way to keep it was
 * to name and save a working set, which is a commitment somebody makes about
 * finished work, not about poking at a map. Scratch is the shelf the poking
 * sits on, and "Save as draft" is how it becomes something.
 *
 * ## Three rules
 *
 *  - **A URL always wins.** A scratch is restored only when the address bar
 *    says nothing about the map. Somebody who opened a shared link is
 *    arriving at that link's map, and quietly replacing it with their own
 *    half-finished one would be the product ignoring the thing they clicked.
 *    This composable hands the stored framing BACK rather than applying it,
 *    so the host — which owns the URL and the per-layer routing — decides.
 *  - **Nothing is auto-created.** The watcher has no `immediate`, so a
 *    reader who opens the map and leaves writes no document. The first save
 *    is the first thing they changed.
 *  - **An autosave never surfaces an error.** A failed write returns false
 *    and says nothing: a reader panning a map must not be shown a toast
 *    about storage. The one caller that needs to know is the one clearing a
 *    scratch after a draft was made from it.
 */

import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useAuth } from '@/composables/useAuth'
import {
  clearScratch,
  fetchScratch,
  saveScratch,
  type ScratchSurface,
  type SetFraming,
} from '@/lib/workingSets'
import {
  drawnLayerIdsOf,
  framingOf,
  type MapLayerState,
  type MapQueryState,
} from '@/composables/useMapState'
import type { MapFocus } from '@/lib/mapDeepLinks'

/**
 * How long after a change the scratch is written.
 *
 * Two seconds, which is above a drag of a weight slider (a run of changes
 * ending when the thumb is let go) and below the point a reader would have
 * closed the tab. The viewport is the noisiest input — a pinch-zoom fires a
 * run of `moveend`s — and it rides the same debounce as everything else, so
 * one gesture is one write.
 */
export const SCRATCH_DEBOUNCE_MS = 2000

export interface ScratchOptions {
  surface: ScratchSurface
  /** The same `MapLayerState` the canvas draws from. */
  layers: MapLayerState
  /** …and its query, for the live weights, filters and limit. */
  query: MapQueryState
  /** MW-2's record the surface was opened on, forwarded into the framing. */
  focus?: () => MapFocus | null
  /**
   * Write only while this says so.
   *
   * The host's business, and two things live in it: whether there is a
   * logged-in reader at all (a scratch is per profile), and whether a
   * restore is in flight — a map still applying a `?view=` must not save the
   * half-applied state over the reader's own.
   */
  enabled?: () => boolean
  /** Test seam. */
  debounceMs?: number
}

export function useScratch(options: ScratchOptions) {
  const { internalUser } = useAuth()
  const delay = options.debounceMs ?? SCRATCH_DEBOUNCE_MS

  /** Has anything been written for this surface in this session, or was a
   *  document found on the way in? What the bar's "Scratch · N layers" state
   *  is allowed to claim. */
  const exists = ref(false)
  /** When the last write landed, as an ISO stamp. '' until one has. */
  const savedAt = ref('')

  let timer: ReturnType<typeof setTimeout> | null = null

  function cancel(): void {
    if (timer) clearTimeout(timer)
    timer = null
  }

  /** What is drawn right now, which is what the bar counts. Read off the live
   *  map and never off the stored document: the two are the same thing two
   *  seconds apart, and the number beside the word "Scratch" has to be the
   *  one on the screen. */
  const drawn = computed(() => drawnLayerIdsOf(options.layers))

  function allowed(): boolean {
    if (!internalUser.value) return false
    return options.enabled ? options.enabled() : true
  }

  /** This map, as the framing a scratch stores and a draft would take. */
  function framing(): SetFraming {
    return framingOf(options.layers, options.query, options.focus?.() ?? null)
  }

  /** Write now, skipping the debounce. Returns whether it landed. */
  async function save(): Promise<boolean> {
    cancel()
    if (!allowed()) return false
    const ok = await saveScratch(options.surface, framing())
    if (ok) {
      exists.value = true
      savedAt.value = new Date().toISOString()
    }
    return ok
  }

  /** Forget it — what "Save as draft" does once the draft exists. */
  async function clear(): Promise<boolean> {
    cancel()
    const ok = await clearScratch(options.surface)
    if (ok) {
      exists.value = false
      savedAt.value = ''
    }
    return ok
  }

  /**
   * The stored framing for this surface, or null.
   *
   * Handed back rather than applied — see the module docblock's first rule.
   * The host checks its own URL first and routes the layers the way a
   * `?layers=` link is routed, because only it knows which ids are county
   * measures, which are overlays and which need a loader.
   */
  async function restore(): Promise<SetFraming | null> {
    if (!internalUser.value) return null
    const doc = await fetchScratch(options.surface)
    if (!doc) return null
    exists.value = true
    savedAt.value = doc.updatedAt
    return doc.state
  }

  /**
   * Everything about this map that is worth writing down, as one value to
   * watch.
   *
   * A signature rather than a deep watch over four reactive objects: the
   * layer state holds the county data store and the fetched point
   * collections, and a deep watcher over that would walk 3,142 counties on
   * every repaint.
   */
  const signature = computed(() =>
    JSON.stringify([
      drawn.value,
      options.query.scoring.value.map(l => [l.layerId, l.weight, l.direction]),
      options.query.filters.value,
      options.query.limit.value,
      options.query.regionStates.value,
      options.layers.viewport.value,
    ]),
  )

  // No `immediate`: a reader who opens the surface and changes nothing writes
  // no document, which is the "never auto-create anything" rule.
  watch(signature, () => {
    if (!allowed()) return
    cancel()
    timer = setTimeout(() => {
      timer = null
      void save()
    }, delay)
  })

  onBeforeUnmount(cancel)

  return {
    /** Whether this surface has a scratch — found on the way in, or written
     *  since. */
    exists,
    savedAt,
    /** What is drawn, which is what "Scratch · 3 layers" counts. */
    drawn,
    framing,
    save,
    clear,
    restore,
    /** Stop the pending write without clearing the document — for a host
     *  that is about to navigate away from a state it does not want kept. */
    cancel,
  }
}

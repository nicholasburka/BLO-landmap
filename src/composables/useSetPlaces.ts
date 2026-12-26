/**
 * The marked places of the set a page is SHOWING (PP-A4).
 *
 * `selections.ts` keeps a store for the reader's CURRENT set, and the page may
 * be showing a different one — so this reads the set the page fetched and
 * writes with that set's slug. When the two are the same set, a "Mark" pressed
 * anywhere else reaches this list too (the watcher below).
 *
 * It lives with the page and not in the Marked places tab, because the tab
 * label counts these, "Only marked places" filters the other tabs by them, and
 * the page provides them to every county control inside it (`PLACE_HOME`).
 */
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { friendlyError } from '@/lib/errors'
import {
  DEFAULT_SELECTION_ID,
  applyChange,
  forgetRemoval,
  noteRemoval,
  patchSelection,
  placesReady,
  placesSet,
  places as currentPlaces,
  putBack,
  removalFrom,
  saveSelection,
  selectionName,
  selectionOf,
  type Selection,
  type SelectionChange,
} from '@/lib/selections'

interface Held {
  name: string
  places: string[]
}

type Edit = SelectionChange & { name?: string }

const applied = (held: Held, edit: Edit): Held => ({
  name: edit.name ?? held.name,
  places: applyChange(held.places, edit),
})

export function useSetPlaces(set: Ref<{ slug: string; selections?: Selection[] } | null>) {
  /** As the server last gave it. */
  const saved = shallowRef<Held>({ name: selectionName(null), places: [] })
  /** Sent or waiting to be. What is shown is `saved` with these applied, so
   *  taking a refused one back cannot undo its neighbours. */
  const pending = shallowRef<Edit[]>([])
  const error = ref('')

  watch(
    set,
    now => {
      const held = selectionOf(now)
      saved.value = { name: selectionName(held), places: held?.places ?? [] }
    },
    { immediate: true },
  )

  watch(
    () => (placesReady.value && set.value && placesSet.value?.slug === set.value.slug ? currentPlaces.value : null),
    places => {
      if (places) saved.value = { ...saved.value, places }
    },
  )

  const shown = computed(() => pending.value.reduce(applied, saved.value))
  const places = computed(() => shown.value.places)
  // A county table asks once per row, so this is a lookup and not a scan.
  const held = computed(() => new Set(places.value))

  /** One at a time: two quick moves must arrive in the order they were made. */
  let queue: Promise<unknown> = Promise.resolve()

  async function edit(change: Edit): Promise<boolean> {
    const slug = set.value?.slug
    if (!slug) return false
    error.value = ''
    pending.value = [...pending.value, change]
    const sent = queue.then(() =>
      change.name === undefined
        ? patchSelection(slug, DEFAULT_SELECTION_ID, change)
        : saveSelection(slug, DEFAULT_SELECTION_ID, { name: change.name }),
    )
    queue = sent.catch(() => {})
    try {
      const selection = await sent
      if (set.value?.slug === slug) saved.value = { name: selectionName(selection), places: selection.places }
      return true
    } catch (err) {
      error.value = friendlyError(err, 'That change could not be saved.')
      return false
    } finally {
      pending.value = pending.value.filter(p => p !== change)
    }
  }

  /** The last county unmarked here, while it can still be put back. */
  const removed = computed(() => {
    const removal = set.value ? removalFrom(set.value.slug) : null
    return removal && !held.value.has(removal.geoId) ? removal : null
  })

  async function mark(geoId: string): Promise<boolean> {
    const slug = set.value?.slug ?? ''
    const done = await edit({ add: [geoId] })
    if (done) forgetRemoval(slug, geoId)
    return done
  }

  /** At once, with no question: `undo` is why none is needed. */
  async function unmark(geoId: string, name: string): Promise<boolean> {
    const slug = set.value?.slug ?? ''
    const before = places.value
    const done = await edit({ remove: [geoId] })
    if (done) noteRemoval(slug, geoId, name, before)
    return done
  }

  /** Back where it was. An `order` drops nothing, so a county marked meanwhile
   *  stays. A refused one is still offered. */
  async function undo(): Promise<boolean> {
    const last = removed.value
    if (!last) return false
    const done = await edit({ add: [last.geoId], order: putBack(places.value, last) })
    if (done) forgetRemoval(last.slug, last.geoId)
    return done
  }

  return {
    name: computed(() => shown.value.name),
    places,
    has: (geoId: string) => held.value.has(geoId),
    /** The set's other selections: named, not yet openable. */
    others: computed(() => (set.value?.selections ?? []).filter(s => s.id !== DEFAULT_SELECTION_ID)),
    /** The last edit that failed, as a sentence. Cleared by the next. */
    error,
    removed,
    mark,
    unmark,
    undo,
    /** Shown at once and taken back if refused; resolves to whether it held. */
    change: (change: SelectionChange) => edit(change),
    rename: (name: string) => edit({ name }),
  }
}

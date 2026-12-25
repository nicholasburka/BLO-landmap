/**
 * The places of the set a page is SHOWING (PP-A4).
 *
 * `selections.ts` keeps a store for the reader's CURRENT set, and the page may
 * be showing a different one — so this reads the set the page fetched and
 * writes with that set's slug. When the two are the same set, an "Add to
 * Places" pressed anywhere else reaches this list too (the watcher below).
 *
 * It lives with the page and not in the Places tab, because the tab label
 * counts these and "Only these" filters the other tabs by them.
 */
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { friendlyError } from '@/lib/errors'
import {
  DEFAULT_SELECTION_ID,
  DEFAULT_SELECTION_NAME,
  patchSelection,
  places as currentPlaces,
  placesReady,
  placesSet,
  saveSelection,
  selectionOf,
  type Selection,
  type SelectionChange,
} from '@/lib/selections'

interface Held {
  name: string
  places: string[]
}

type Edit = SelectionChange & { name?: string }

/** One edit, as the server applies it: remove, then add, then reorder, and an
 *  order never drops a place it does not name. */
function applied(held: Held, edit: Edit): Held {
  const kept = new Set(held.places.filter(p => !edit.remove?.includes(p)))
  for (const place of edit.add ?? []) kept.add(place)
  const first = (edit.order ?? []).filter(p => kept.has(p))
  return { name: edit.name ?? held.name, places: [...new Set([...first, ...kept])] }
}

export function useSetPlaces(set: Ref<{ slug: string; selections?: Selection[] } | null>) {
  /** As the server last gave it. */
  const saved = shallowRef<Held>({ name: DEFAULT_SELECTION_NAME, places: [] })
  /** Sent or waiting to be. What is shown is `saved` with these applied, so
   *  taking a refused one back cannot undo its neighbours. */
  const pending = shallowRef<Edit[]>([])
  const error = ref('')

  watch(
    set,
    now => {
      const held = selectionOf(now)
      saved.value = { name: held?.name ?? DEFAULT_SELECTION_NAME, places: held?.places ?? [] }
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
      const { name, places } = await sent
      if (set.value?.slug === slug) saved.value = { name, places }
      return true
    } catch (err) {
      error.value = friendlyError(err, 'That change could not be saved.')
      return false
    } finally {
      pending.value = pending.value.filter(p => p !== change)
    }
  }

  return {
    name: computed(() => shown.value.name),
    places: computed(() => shown.value.places),
    /** The set's other selections: named, not yet openable. */
    others: computed(() => (set.value?.selections ?? []).filter(s => s.id !== DEFAULT_SELECTION_ID)),
    /** The last edit that failed, as a sentence. Cleared by the next. */
    error,
    /** Shown at once and taken back if refused; resolves to whether it held. */
    change: (change: SelectionChange) => edit(change),
    rename: (name: string) => edit({ name }),
  }
}

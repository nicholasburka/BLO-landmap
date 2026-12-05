/**
 * Opening and closing a map pane beside a page's own content (P6-14).
 *
 * Every "Show on map" used to be a link to `/?layers=…&fit=…`: it left the
 * page you were reading, and the URL could say *which layer* and *where to
 * look* but never *which rows you were looking at*. A pane says both without
 * going anywhere — so the state behind one is three things, and all three are
 * the same on every page that offers it:
 *
 *  - **Is there room?** A map beside something else wants a desktop. The
 *    breakpoint is `MAP_PANE_QUERY`, shared with the chat pane.
 *  - **Is it open?** The host keeps the pane behind a `v-if` on this, which is
 *    what stops a reader who never opens it from downloading a county file.
 *  - **It closes itself when the window narrows past the breakpoint, and opens
 *    itself again when the room comes back.** Hiding it in CSS instead would
 *    leave a phone running a WebGL context it cannot see — but closing without
 *    reopening left the page saying "there is not room for a map here" on a
 *    1,440px window, because the hosts only call `open()` from a watcher on
 *    their own state and widening changes none of it. Reopening is for the
 *    width alone: a reader who pressed X meant it, and stays closed.
 *
 * MW-1 adds a fourth thing, and it is a *second* state rather than a second
 * component: **is it expanded?** Expanded, the pane fills the content area
 * under the site header and the library strip — which stay — so an expanded
 * map is still the library page it was opened from, and minimizing is the way
 * back with the host page and its state untouched. It is a class on the
 * mounted pane; nothing remounts, because a remount is a second WebGL context
 * and a second county download. A host mirrors it in its own URL through the
 * optional `route` hook (`?map=full`), so a reload restores it.
 *
 * The pane's chrome — header, X, Expand, the canvas — is `MapPane.vue`. This
 * is only the switch, so a page can offer the button without owning any of
 * that.
 */
import { onMounted, ref, watch, type Ref } from 'vue'
import { useMediaQuery, MAP_PANE_QUERY } from '@/composables/usePhoneLayout'

/**
 * MW-1: how a host mirrors "expanded" in its own URL, as `?map=full`.
 *
 * The route stays the host's — this composable has no business knowing
 * whether a page is a dataset or a conversation, and two hosts writing the
 * same query key through their own router is the whole of the contract. A
 * host implements it with `router.replace`, never `push`: the back button
 * must leave the page rather than step back through expand states, and a
 * reload still restores one.
 */
export interface MapPaneRoute {
  /** Does the URL say the pane is expanded right now? */
  isFull: () => boolean
  /** Say so, or stop saying so. Called only when the state actually changes. */
  setFull: (full: boolean) => void
}

export interface MapPaneToggle {
  /** Wide enough to hold a map beside the content (≥1024 px). */
  canOpen: Ref<boolean>
  /** Whether the pane is mounted. `v-if` on this, not `v-show`. */
  isOpen: Ref<boolean>
  /**
   * MW-1: whether the open pane fills the content area under the site
   * chrome. A CLASS on the mounted pane, never a remount — see `MapPane`.
   */
  expanded: Ref<boolean>
  /** Open it, if this viewport can hold one. */
  open: () => void
  /** Close it, running `onClose` if it was in fact open. */
  close: () => void
  toggle: () => void
  /** Fill the content area. Opens the pane first if it is shut. */
  expand: () => void
  /** Back to a pane beside the page. The host page was never disturbed. */
  minimize: () => void
}

export function useMapPane(
  options: { onClose?: () => void; route?: MapPaneRoute } = {},
): MapPaneToggle {
  const canOpen = useMediaQuery(MAP_PANE_QUERY)
  const isOpen = ref(false)
  const expanded = ref(false)

  /** Write the URL only on a real change, so a close that closed nothing —
   *  or a minimize of a pane that was never expanded — is not a navigation. */
  const setExpanded = (full: boolean): void => {
    if (expanded.value === full) return
    expanded.value = full
    options.route?.setFull(full)
  }

  /**
   * Somebody wants this pane open and the WIDTH is the only thing stopping it.
   *
   * One flag covers both ways that happens, because they are the same thing:
   * the host asked while the window was too narrow (a page opened on a small
   * window and then widened), or it was open and the window narrowed under it.
   * Cleared by any deliberate close — a reader who pressed X and then resized
   * did not ask for the map back.
   */
  let wantsOpen = false

  const open = (): void => {
    // A phone gets the link it has always had, not a pane it cannot read.
    if (canOpen.value) {
      isOpen.value = true
      wantsOpen = false
    } else {
      wantsOpen = true
    }
  }

  const close = (): void => {
    wantsOpen = false
    // Minimize first, whether or not it was open: the URL must not keep
    // saying `?map=full` about a pane that is gone, or a reload would bring
    // back a full-screen map nobody asked for.
    setExpanded(false)
    if (!isOpen.value) return
    isOpen.value = false
    options.onClose?.()
  }

  const toggle = (): void => {
    if (isOpen.value) close()
    else open()
  }

  /**
   * MW-1: fill the content area under the site chrome.
   *
   * Opening first means "expand" is one press from anywhere — a host's
   * header button, a keyboard shortcut later — and the breakpoint still
   * decides: below it there is no pane to expand, and a phone keeps the deep
   * link it has always had.
   */
  const expand = (): void => {
    if (!isOpen.value) open()
    if (isOpen.value) setExpanded(true)
  }

  const minimize = (): void => {
    setExpanded(false)
  }

  // MW-1: the URL is the one state that outlives a reload, so it is what the
  // pane starts from. In `onMounted` because `useMediaQuery` reads the width
  // there too, and it registered its hook first — so `canOpen` is settled by
  // the time this runs, and `?map=full` on a phone opens nothing.
  onMounted(() => {
    if (!canOpen.value || !options.route?.isFull()) return
    open()
    // Assigned rather than `expand()`ed: the URL already says this, and
    // writing it back would be a navigation to the page we are already on.
    if (isOpen.value) expanded.value = true
  })

  // Narrowing past the breakpoint closes the pane. One path out means a host's
  // `onClose` runs whether a person pressed the X or resized the window.
  watch(canOpen, wide => {
    if (!wide) {
      const wasOpen = isOpen.value
      close()
      // Set after `close`, which clears it: this is the one close that is not
      // a decision, so it is the one that can be undone.
      wantsOpen = wasOpen
    } else if (wantsOpen) {
      open()
    }
  })

  return { canOpen, isOpen, expanded, open, close, toggle, expand, minimize }
}

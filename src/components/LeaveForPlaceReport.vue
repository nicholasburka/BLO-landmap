<template>
  <!-- The control itself stays the host's: its own class, its own place in the
       row, still an <a href> (a Go is a link, P9-13). `ask` is what it hangs
       on `@click.capture`. -->
  <slot :ask="ask" />
  <!-- Out of the host's box: the county modal is `transform`ed, so a fixed
       panel inside it would be fixed to the modal and not to the screen. -->
  <Teleport to="body">
    <div v-if="destination" class="leave-backdrop" data-testid="leave-place-backdrop" @click.self="stay">
      <div
        ref="panelEl"
        class="leave-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Leave for the place report?"
        aria-describedby="leave-place-text"
        data-testid="leave-place"
      >
        <p id="leave-place-text" class="leave-text">
          This opens a place report for <strong>{{ county }}</strong>: {{ sources }} that covers it, checked at
          once. You will leave this page.
        </p>
        <p class="blo-actions leave-acts">
          <!-- A Go, so a link, and not filled: it writes nothing. -->
          <RouterLink
            class="blo-act blo-act--lg"
            data-testid="leave-place-continue"
            :to="destination"
            @click="destination = ''"
          >Continue</RouterLink>
          <button type="button" class="blo-act leave-stay" data-testid="leave-place-stay" @click="stay">Stay</button>
        </p>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * "Place report →" asks before it takes you away (RF-3).
 *
 * It is the main affordance on a county, and it navigates — so a reader part
 * way through a dataset, a set or a map lost it to one press. The three places
 * that offer it (`CountyRail`, `SetCountyDrawer`, `CountyModal`) wrap their
 * link in this:
 *
 *   <LeaveForPlaceReport :to="placeHref" :county="label" v-slot="{ ask }">
 *     <RouterLink :to="placeHref" @click.capture="ask">Place report →</RouterLink>
 *   </LeaveForPlaceReport>
 *
 * It asks only where leaving loses something the way back cannot bring back.
 * The safe answer is the default, so a host has to say `nothing-to-lose`:
 *
 *  - `CountyRail` and `CountyModal` on the public map: nothing, unless land
 *    listings are on screen or a view is half named. The map itself is in the
 *    address, which the report's Back link carries (`Map.vue` decides).
 *  - `CountyRail` in a page's map pane: asks. The pane's layers and weights
 *    are in no address.
 *  - `SetCountyDrawer`: asks. The table's sort, "Only marked places" and any
 *    open form on the set's page are in no address.
 *
 * `.capture` is load-bearing: `RouterLink` runs its own click handler before a
 * plain `@click` on it, and by then the page has already changed.
 *
 * Continue also carries the way back (`from=&fromTitle=`, MW-3), for every
 * host that did not already put one in `to` — the public map's rail does,
 * because its URL is also the score it was read under (DP-D4).
 *
 * This ships in the PUBLIC bundle with the rail, so it must not import
 * `@/lib/placeReport`, which pulls in the knowledge base's API clients.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFocusTrap } from '@/composables/useFocusTrap'
import { parseMapDeepLink } from '@/lib/mapDeepLinks'
import { lockBodyScroll, unlockBodyScroll } from '@/lib/scrollLock'

const props = defineProps<{
  /** The host's own `/place?…` link: the county, and the set when scoped. */
  to: string
  /** "Shelby County, TN" — what the question names. */
  county: string
  /** The way back restores all of this page, so go without asking. */
  nothingToLose?: boolean
}>()

const route = useRoute()
const router = useRouter()

/** From a set the report asks that set's sources and no others. */
const sources = computed(() =>
  new URLSearchParams(props.to.split('?')[1]).get('set') ? 'every source in this set' : 'every source we have',
)

/** Where Continue goes. '' is closed. */
const destination = ref('')
const panelEl = ref<HTMLElement | null>(null)
const focusTrap = useFocusTrap(panelEl)

/**
 * What to call the page being left. No page here sets `document.title`, but
 * each has exactly one `<h1>` naming it (App.vue's `siteTitleTag`) — except
 * the public map, whose h1 is the site's name.
 */
function pageTitle(): string {
  if (route.path === '/') return 'the map'
  return document.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() || 'where you were'
}

function withWayBack(to: string): string {
  const [path, query = ''] = to.split('?')
  const params = new URLSearchParams(query)
  if (params.has('from')) return to
  const fromTitle = pageTitle()
  // The reader of `from=` drops a path it will not vouch for (over-long, or
  // with a URL inside a filter). The bare page is a worse way back than the
  // exact one and a much better one than none.
  const readable = parseMapDeepLink({ from: route.fullPath, fromTitle }).origin !== null
  params.set('from', readable ? route.fullPath : route.path)
  params.set('fromTitle', fromTitle)
  return `${path}?${params.toString()}`
}

function ask(event: MouseEvent): void {
  // A new tab or window loses nothing, so it is not asked about. The same
  // presses `RouterLink` itself leaves to the browser.
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  if (props.nothingToLose) {
    void router.push(withWayBack(props.to))
    return
  }
  focusTrap.capture(event.currentTarget as HTMLElement)
  destination.value = withWayBack(props.to)
}

function stay(): void {
  destination.value = ''
  focusTrap.release()
}

/**
 * On `window`, capturing, while the question is up: the county modal and an
 * expanded pane both close on Escape from their own `window` listeners, and
 * the walkthrough steps on the arrows. None of that may happen underneath.
 */
function onKeydown(event: KeyboardEvent): void {
  event.stopPropagation()
  if (event.key === 'Escape') {
    event.preventDefault()
    stay()
  } else if (event.key === 'Enter') {
    // The Enter that opened this, still held down, is not an answer.
    if (event.repeat) event.preventDefault()
    // On Stay, Enter is the browser's own press of Stay.
    else if (!(document.activeElement as HTMLElement | null)?.closest('.leave-stay')) {
      event.preventDefault()
      panelEl.value?.querySelector<HTMLElement>('a')?.click()
    }
  } else {
    focusTrap.onKeydown(event)
  }
}

function listen(on: boolean): void {
  if (on) {
    window.addEventListener('keydown', onKeydown, true)
    lockBodyScroll()
  } else {
    window.removeEventListener('keydown', onKeydown, true)
    unlockBodyScroll()
  }
}

watch(() => !!destination.value, async open => {
  listen(open)
  if (!open) return
  await nextTick()
  focusTrap.focusFirst()
})

onBeforeUnmount(() => {
  if (destination.value) listen(false)
})
</script>

<style scoped>
/* Over the county modal (1000), under the welcome (1100). */
.leave-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(17, 17, 17, 0.35);
}

.leave-panel {
  width: 100%;
  max-width: 420px;
  padding: 16px 18px;
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: var(--blo-radius-panel, 8px);
  box-shadow: var(--blo-shadow-panel);
}

.leave-text {
  margin: 0 0 14px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--blo-ink, #111);
}

.leave-acts {
  margin: 0;
}

.leave-stay {
  padding: 6px 18px;
  font-size: 13px;
  border-radius: 6px;
}
</style>

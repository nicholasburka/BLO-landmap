<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import StagingGate from './components/StagingGate.vue'
import KbNav from '@/components/KbNav.vue'
import GlobalSearch from './components/GlobalSearch.vue'
// Lazy on purpose: the help drawer and the phone Menu are internal-only, and
// their copy has no business in the public entry chunk (P5-19 bundle rule).
const InternalHeaderTools = defineAsyncComponent(() => import('./components/InternalHeaderTools.vue'))
// P5-60: the shared phone rules for the internal surfaces. Lazy and gated on
// `internalUser` for the same reason — a logged-out visitor's map must never
// load a byte of them, so the public header cannot shift by a pixel.
const InternalMobileStyles = defineAsyncComponent(() => import('./components/InternalMobileStyles.vue'))
import { recordFirstRunVisit } from './lib/firstRun'
import { useAuth } from './composables/useAuth'
import { adoptScratch, keepScratch, loadPlaces, placesSet, scratchToMove } from './lib/selections'

// Internal-session entry point (phase 5): "Log in" for visitors, the
// username (→ /account) once authenticated. Logged out, this link is the
// only visible difference from the public map.
const { internalUser, internalAuthSettled } = useAuth()

// P6-13: the sitewide header carries the things that ARE sitewide — Map,
// About, Library — and nothing else. Search, Chat and New moved into the
// library's own strip (see KbNav), because that is what they are: this spec's
// three FUNCTIONS over its three RESOURCES, both halves belonging to the
// library and not to the site. P6-5 had put all four next to Map and About,
// which said they were site-level destinations; standing on Search, nothing
// in the chrome said you were inside the library at all.
//
// `Library` still sits inside ONE `<template v-if>` rather than carrying its
// own: a false v-if renders a `<!--v-if-->` marker and the logged-out
// header's byte-for-byte snapshot counts them — one template renders one
// marker whether it holds one link or four, which is exactly why removing
// three links leaves that snapshot untouched. (Template comments are rendered
// too, which is why this explanation lives here and not beside the markup.)
// P5-60 (mobile pass): `data-internal-nav` on the <nav> is the hook every
// collapsed-header rule hangs off. Bound to `undefined` when logged out, so no
// attribute is rendered at all and the public header's markup is byte-for-byte
// what it was — and after a logout the rules stop matching even though the
// lazily-loaded stylesheet is still in the document. Nothing else in this file
// changes for a logged-out visitor.
const route = useRoute()
// P5-65: every internal surface is a knowledge-base page, so the header stops
// calling any of them the public map. P5-73 added /account, which is reachable
// only from inside; P6-5 adds the four new surfaces and the three browsers.
// `sets` and `chat-context` were missing until 2026-11-27, which is why a
// working set's page and "What chat is given" wore the public site title and,
// once the strip moved here, had no strip.
const INTERNAL_PATHS =
  /^\/(kb|search|chat|chat-context|new|datasets|docs|analysis|place|compare|sets|layers|library|wiki|views|account)(\/|$)/
const inKnowledgeBase = computed(() => !!internalUser.value && INTERNAL_PATHS.test(route.path))

// "Library" is the landing AND everything you browse from it, so it stays lit
// while somebody is three clicks deep in a dataset — and now also while they
// are searching, chatting or adding, because those are inside the library too.
// P6-13 narrowed this from `(search|chat|new|account)`: treating the three
// functions as NOT the library was the plane confusion written down in code,
// and it put the header's only lit item out while you used one. `/account` is
// the one internal page that genuinely belongs to the person, not the library.
const OWN_PAGES = /^\/(account)(\/|$)/
const inLibrary = computed(() => inKnowledgeBase.value && !OWN_PAGES.test(route.path))
const siteTitle = computed(() => (inKnowledgeBase.value ? 'BLO Library' : 'U.S. Livability Index'))
// One <h1> per page (UX audit 2026-11-27, finding 9; open since the 2026-10-09
// coherence review). Every page but two has a title of its own — About and
// login included — so the site's name is a <p> there. The two without one
// keep it as their h1: the public map, and /new, whose chooser is its heading
// by design.
const OWN_HEADING_FREE = /^\/(new)?(\/|$)/
const siteTitleTag = computed(() => (OWN_HEADING_FREE.test(route.path) ? 'h1' : 'p'))

// MW-1: how tall the chrome above a page is, published as a CSS variable.
//
// An expanded map pane is `position: fixed` under the header and the strip —
// *still a library page*, which is Nick's decision about what expanding means
// — so it needs their combined height, and nothing in CSS can tell it: the
// header's height is its padding plus whichever of the logo and the title is
// taller, and the strip is only on library pages. So it is measured.
//
// On `:root` rather than on `.app-container`, so a pane is free to be fixed,
// portalled or nested anywhere and still read it.
const headerEl = ref<HTMLElement | null>(null)
const stripEl = ref<HTMLElement | null>(null)
const noticeEl = ref<HTMLElement | null>(null)
let chromeSizes: ResizeObserver | null = null

function measureChrome(): void {
  const height = [headerEl, stripEl, noticeEl].reduce((sum, el) => sum + (el.value?.offsetHeight ?? 0), 0)
  document.documentElement.style.setProperty('--blo-chrome-height', `${height}px`)
}

function watchChrome(): void {
  chromeSizes?.disconnect()
  chromeSizes = new ResizeObserver(measureChrome)
  if (headerEl.value) chromeSizes.observe(headerEl.value)
  if (stripEl.value) chromeSizes.observe(stripEl.value)
  if (noticeEl.value) chromeSizes.observe(noticeEl.value)
  measureChrome()
}

// The strip comes and goes with the route and the notice with its news, so
// what is being observed changes.
watch([stripEl, noticeEl], () => watchChrome())
onMounted(watchChrome)
onBeforeUnmount(() => {
  chromeSizes?.disconnect()
  chromeSizes = null
  document.documentElement.style.removeProperty('--blo-chrome-height')
})

// P5-43: the first-run checklist ticks itself off from the pages someone
// visits, so the watching has to live here rather than on the landing — the
// visits it cares about happen while the landing is unmounted. Logged-out
// visitors are never tracked and nothing is written for them.
// P5-71: only the steps a URL can honestly prove are matched from a visit —
// `/search?q=` cannot exist until somebody searched, and `/place?address=`
// cannot exist until somebody ran a report. The rest are actions, and the
// surface that performs one calls completeFirstRunStep.
const router = useRouter()
router.afterEach((to, from) => {
  if (internalUser.value) recordFirstRunVisit(to.path, to.query)
  // Read by now. A map or a comparison rewriting its own query is not leaving.
  if (noticeWasUp && to.path !== from.path) movedNotice.value = ''
})
// Was there a notice when this navigation began? One that went up while a
// lazy page was still on its way (a cold load, a login) has not been read.
let noticeWasUp = false
router.beforeEach(() => {
  noticeWasUp = movedNotice.value !== ''
})

// PP-A3: where the reader's places go is session state, so it is loaded here,
// once, for the badge and every "Mark" control. `loadPlaces` waits
// for `/api/me` itself, and asks nothing for a logged-out visitor.
onMounted(() => void loadPlaces())

// The shortlist this browser kept moves into the current set as soon as there
// is one: at boot, or when a set is chosen or started. Into a DRAFT, that is:
// a published set is the team's, so the shell asks first (`scratchToMove`) and
// keeps asking until it is answered. `placesSet` is null
// until the session has settled and the set is known, so this cannot run
// early. Said once, in the shell, because the set may have been chosen on any
// page. A move that fails says nothing: the shortlist is still there, and the
// next load tries again.
const movedNotice = ref('')
watch(
  () => (placesSet.value ? `${placesSet.value.slug} ${placesSet.value.draft}` : ''),
  async set => {
    if (!set) movedNotice.value = ''
    else if (placesSet.value?.draft) await moveShortlist()
  },
  { immediate: true },
)

async function moveShortlist(): Promise<string | undefined> {
  const { moved, setName, error } = await adoptScratch()
  // Not to whoever logs in next.
  if (moved > 0 && placesSet.value) {
    movedNotice.value = `${counties(moved)} ${moved === 1 ? 'is' : 'are'} now marked in ${setName}`
  }
  return error
}

const counties = (n: number) => `${n} shortlisted ${n === 1 ? 'county' : 'counties'}`

const moving = ref(false)
const moveError = ref('')

async function moveAsked(): Promise<void> {
  moving.value = true
  moveError.value = ''
  moveError.value = (await moveShortlist()) ?? ''
  moving.value = false
}

function keepAsked(): void {
  keepScratch()
  moveError.value = ''
  movedNotice.value = 'Kept on this device. Compare still offers them.'
}
</script>

<template>
  <div class="app-container">
    <!-- `ref` is not an attribute: it is compiled away, so the logged-out
         header's byte-for-byte snapshot is untouched by the measurement. -->
    <header ref="headerEl">
      <nav :data-internal-nav="internalUser ? '' : undefined">
        <a href="https://blacklandownership.com" target="_blank" rel="noopener noreferrer" class="logo-link">
          <img src="/BLO-FAVICON.png" alt="BLO Logo" class="logo" />
        </a>
        <component :is="siteTitleTag" class="site-title">{{ siteTitle }}</component>
        <RouterLink to="/">Map</RouterLink>
        <RouterLink to="/about">About</RouterLink>
        <template v-if="internalUser">
          <RouterLink to="/kb" :class="{ 'router-link-exact-active': inLibrary }">Library</RouterLink>
        </template>
        <GlobalSearch v-if="internalUser" />
        <InternalHeaderTools v-if="internalUser" />
        <RouterLink v-if="internalUser" to="/account" class="internal-entry">{{
          internalUser.username
        }}</RouterLink>
        <!-- DP-A9.11: a neutral placeholder until `/api/me` has answered.
             `internalUser` is null both for a logged-out reader and for a
             reader whose session has not been checked yet, so this slot
             rendered "Log in" for a second or so on every cold load of a
             signed-in session and then swapped it for the username. A
             placeholder holds the width without claiming anything; it is
             `aria-hidden` because "we are still asking" is not news a screen
             reader needs, and it is not a link, so a keyboard cannot land on
             a control that is about to become a different one. -->
        <span
          v-else-if="!internalAuthSettled"
          class="internal-entry internal-entry--pending"
          data-testid="nav-auth-pending"
          aria-hidden="true"
        >&nbsp;</span>
        <RouterLink v-else to="/login" class="internal-entry">Log in</RouterLink>
      </nav>
    </header>

    <!-- The library's strip, rendered ONCE here rather than by each page (UX
         audit 2026-11-27). Inside the pages it sat at each page's own left
         edge — x = 16 on chat, 40 on a set, 270 on the landing, 310 on
         Datasets, 380 on an entry — so the one fixed thing in the library
         moved every time you clicked. /account is the person's page, not the
         library's, and gets none. -->
    <div v-if="inLibrary" ref="stripEl" class="kb-strip" data-testid="kb-strip">
      <KbNav />
    </div>

    <div v-if="scratchToMove || movedNotice" ref="noticeEl" class="app-notice" data-testid="places-moved">
      <template v-if="scratchToMove">
        <span role="status">
          You have {{ counties(scratchToMove.count) }}. Mark
          {{ scratchToMove.count === 1 ? 'it' : 'them' }} in {{ scratchToMove.setName }}? Everyone on the team can see
          this set.
        </span>
        <button type="button" class="blo-act" :disabled="moving" data-testid="places-move" @click="moveAsked">
          {{ moving ? 'Marking…' : scratchToMove.count === 1 ? 'Mark it' : 'Mark them' }}
        </button>
        <button type="button" class="blo-act" :disabled="moving" data-testid="places-keep" @click="keepAsked">
          Keep on this device
        </button>
        <span v-if="moveError" class="app-notice-error" role="alert">{{ moveError }}</span>
      </template>
      <template v-else>
        <span role="status">{{ movedNotice }}</span>
        <button type="button" class="blo-act" data-testid="places-moved-dismiss" @click="movedNotice = ''">Dismiss</button>
      </template>
    </div>

    <main>
      <!-- P5-86: no fallback. While a lazy route's chunk is in flight
           `Component` is undefined and the slot renders nothing — the header
           stays, and the shell never mounts the map behind a page that has no
           use for it (which used to start 10 MB of county downloads on every
           internal page and on /login). The map is rendered by HomeView, for
           `/` alone. -->
      <RouterView v-slot="{ Component }">
        <component v-if="Component" :is="Component" />
      </RouterView>
    </main>

    <!-- Staging gate: renders only when VITE_STAGING_GATE_ENABLED=true
         on this build. On prod the flag is unset so the component is
         entirely no-op. -->
    <StagingGate />

    <!-- Outside <header> on purpose: it draws nothing, and keeping it out of
         the header means the logged-out header markup is untouched. -->
    <InternalMobileStyles v-if="internalUser" />
  </div>
</template>

<style>
.app-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

/* The site header only. A bare `header` styled every <header> on every page,
   which indented and underlined the headings inside other components. */
.app-container > header {
  background-color: var(--blo-cream);
  border-bottom: 1px solid var(--blo-cream-divider);
  padding: 12px 20px;
}

nav {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.logo-link {
  display: flex;
  align-items: center;
  margin-right: 0.5rem;
}

.logo {
  height: 32px;
  width: 32px;
  transition: opacity 0.2s;
}

.logo:hover {
  opacity: 0.8;
}

.site-title {
  margin: 0;
  font-family: var(--blo-font-display);
  font-size: 1.4rem;
  font-weight: 500;
  letter-spacing: -0.01em;
  color: var(--blo-ink);
}

/* The strip shares the header's horizontal padding, so it lines up with the
   logo on every page; the pages own the space below it. */
.kb-strip {
  padding: 0 20px;
  background-color: var(--blo-cream);
}

.kb-strip .kb-nav {
  margin-bottom: 0;
}

.app-notice {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
  margin: 0;
  padding: 6px 20px;
  font-size: var(--blo-text-meta);
  color: var(--blo-ink);
  background-color: var(--blo-cream);
  border-bottom: 1px solid var(--blo-cream-divider);
}

.app-notice-error {
  color: var(--blo-orange-deep);
}

main {
  flex-grow: 1;
  display: flex;
  min-height: 0;
}

/* The route slot fills the shell (the map on `/`, a page everywhere else). */
main > :first-child {
  flex-grow: 1;
}

nav a {
  color: var(--blo-stone);
  text-decoration: none;
  font-size: 13px;
  font-weight: 500;
  padding: 4px 8px;
  border-radius: var(--blo-radius-input);
  transition: color 120ms ease, background-color 120ms ease;
}

nav a:hover {
  color: var(--blo-ink);
  background-color: rgba(17, 17, 17, 0.04);
}

nav a.router-link-exact-active {
  color: var(--blo-green-deep);
  font-weight: 600;
}

/* The site header on a phone: the title keeps to one line and every link to
   its own. The logged-in header has its own rules (`InternalMobileStyles`). */
@media (max-width: 640px) {
  .app-container > header nav:not([data-internal-nav]) {
    gap: 2px;
  }

  .app-container > header nav:not([data-internal-nav]) .logo-link {
    padding: 0;
  }

  .app-container > header nav:not([data-internal-nav]) .site-title {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 1.05rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .app-container > header nav:not([data-internal-nav]) a:not(.logo-link) {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 0 7px;
    white-space: nowrap;
  }
}

/* Unobtrusive internal entry: quieter than the public nav links until
   hovered, so logged-out visitors barely register it. */
nav a.internal-entry {
  color: var(--blo-stone-soft);
  font-weight: 400;
}

/* DP-A9.11: the same box as the link it stands in for, so the nav does not
   shift when the answer arrives. */
.internal-entry--pending {
  display: inline-block;
  min-width: 3.5em;
  pointer-events: none;
}

nav a.internal-entry:hover,
nav a.internal-entry.router-link-exact-active {
  color: var(--blo-ink);
}

</style>

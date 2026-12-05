<template>
  <div v-if="mode !== 'none'" class="map-back-strip">
    <RouterLink
      v-if="mode === 'origin' && origin"
      class="blo-act map-back-strip__control"
      data-testid="map-back"
      :to="origin.path"
    >Back to {{ origin.title }}</RouterLink>
    <button
      v-else
      type="button"
      class="blo-act map-back-strip__control"
      data-testid="map-back"
      @click="goBack"
    >Back</button>
  </div>
</template>

<script setup lang="ts">
/**
 * MW-3. The way back from the public map, for a phone (or an old link) that
 * opened `/` from a library page — the public map itself has nowhere else to
 * send you.
 *
 * Two independent sources, never both at once:
 *   - the deep link's own `origin` (`?from=&fromTitle=`, MW-3's addition to
 *     `parseMapDeepLink`) — a named page to go back TO.
 *   - the browser's own history — no named page, just "the thing that was
 *     open before this".
 *
 * `origin` wins when present, even if it turns out to be one this reader
 * cannot be shown (see below) — it does NOT fall back to the history case,
 * because a link that named an origin is a link whose sender is already
 * giving every reader *some* page to return to via the browser's own Back;
 * offering a second, generic Back under a withheld title would just be
 * confusing without being any more honest.
 *
 * The one thing this must never do: show an internal library page's TITLE
 * to a logged-out reader. The query string that carries `fromTitle` is
 * public — anyone can read a shared link — so the gate has to be here, at
 * render time, against who is actually looking at the screen right now.
 */
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import type { MapOrigin } from '@/lib/mapDeepLinks'

const props = defineProps<{ origin: MapOrigin | null }>()

const router = useRouter()
const { internalUser } = useAuth()

/**
 * Path prefixes the LIBRARY writes `from=` for (DatasetView, LibraryEntryView,
 * PlaceView, SetDatasetList, …). Titles from these are internal-only prose —
 * a dataset name, an entry's title — and must never reach an anonymous
 * reader, even though the link itself is just a URL anyone can open.
 *
 * An allowlist of the library's own routes, not a "starts with /library"
 * guess: a route this list has never heard of is public by default, which
 * is the direction a mistake here should fail in.
 */
const INTERNAL_ORIGIN_PATH_PREFIXES = [
  '/library/',
  '/datasets',
  '/docs',
  '/analysis',
  '/sets',
  '/place',
  '/chat',
  '/views',
  '/wiki',
  '/kb',
  '/search',
  '/new',
  '/account',
]

function isInternalOriginPath(path: string): boolean {
  return INTERNAL_ORIGIN_PATH_PREFIXES.some(prefix => path.startsWith(prefix))
}

/** A logged-out reader never sees an internal page's title — the origin is
 *  simply not there for them, same as every other internal thing on the
 *  public map. */
const originSuppressed = computed(() => {
  const origin = props.origin
  return !!origin && isInternalOriginPath(origin.path) && !internalUser.value
})

/**
 * `document.referrer` and `history.length` are read once, at mount: neither
 * changes while this page is open, and re-reading them on every reactive
 * pass would just repeat the same answer. Wrapped in try/catch because
 * `document.referrer` can throw in a locked-down embed, and a thrown error
 * here should degrade to "no Back button", not break the map.
 */
const hasSameOriginReferrer = ref(false)
onMounted(() => {
  try {
    const referrer = document.referrer
    hasSameOriginReferrer.value =
      !!referrer && new URL(referrer).origin === window.location.origin && window.history.length > 1
  } catch {
    hasSameOriginReferrer.value = false
  }
})

const mode = computed<'origin' | 'referrer' | 'none'>(() => {
  if (props.origin) return originSuppressed.value ? 'none' : 'origin'
  return hasSameOriginReferrer.value ? 'referrer' : 'none'
})

function goBack(): void {
  router.back()
}
</script>

<style scoped>
/* Sits directly under the Ask bar (`PromptInput`'s `.prompt-panel`, which
   shares these same left/right/max-width bounds) — same row rhythm as the
   example chips underneath it (`.prompt-chips`' 8px gap), same floating
   "lives over the map" treatment: opaque so the basemap never bleeds
   through the text. */
.map-back-strip {
  position: absolute;
  top: 96px;
  left: 10px;
  right: 270px;
  z-index: 5;
  max-width: 720px;
  display: flex;
}

.map-back-strip__control {
  background: var(--blo-cream, #f7f4ee);
  box-shadow: var(--blo-shadow-panel);
}

/* Mirrors `.prompt-panel`'s own mobile breakpoint: back to normal document
   flow, so this strip lands directly after the (now also in-flow) Ask bar
   regardless of how tall it is — chips, history, whatever is showing. */
@media (max-width: 768px) {
  .map-back-strip {
    position: relative;
    top: auto;
    left: auto;
    right: auto;
    max-width: none;
    margin: 0 8px 8px;
  }
}
</style>

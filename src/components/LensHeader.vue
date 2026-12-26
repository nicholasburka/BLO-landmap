<template>
  <div class="lens-hd">
    <!-- Empty state — single line "Showing X" -->
    <div v-if="!hasActiveQuery" class="lens-hd-empty">
      <span class="lens-hd-prefix">Showing</span>
      <span class="lens-hd-default">{{ showingLine }}</span>
    </div>

    <!-- Active state. Two-row layout so the descriptor has room to
         breathe even on narrow rails:
           row 1: SHOWING eyebrow ··· Start over
           row 2: <descriptor> (e.g. "Black Homeownership")
         The scoring layer's full name lives in the Legend tab below
         and the rank/walk entry is in the Rankings panel + the rail.
         Filter chips remain because they're not surfaced anywhere
         else and they materially change the result set. -->
    <div v-else class="lens-hd-active">
      <div class="lens-hd-active-row">
        <span class="lens-hd-label">Showing</span>
        <button
          v-if="canClear"
          type="button"
          class="lens-hd-clear"
          @click.stop="$emit('clear')"
          aria-label="Start over: clear the filters, the conversation and the listings"
          title="Clears the filters, the conversation and the listings"
        >Start over</button>
      </div>
      <!-- DP-A9.6: two elements, not one string.
           "Fixed broadband at 100/20 Mbps (FCC) +2" was a single truncating
           line, so the reader saw "Fixed broadband at 100/20 Mbps (FC…" and
           the one part that said there were two more layers was the part
           that never survived. The name truncates; the count does not. -->
      <div v-if="descriptorName" class="lens-hd-descriptor" :title="queryDescriptorFull">
        <span class="lens-hd-descriptor-name">{{ descriptorName }}</span>
        <span
          v-if="descriptorMore"
          class="lens-hd-descriptor-more"
          data-testid="lens-descriptor-more"
        >{{ descriptorMore }}</span>
      </div>
      <!-- MW-4: a drawn layer is not part of the query, and the descriptor
           above is built from scored county layers — so with a query running
           AND points on the map, the points were the one thing on screen the
           header never mentioned. -->
      <div v-if="drawnNames" class="lens-hd-drawn" data-testid="lens-drawn">{{ drawnNames }}</div>
      <div v-if="filterChips.length > 0" class="lens-hd-chips">
        <span
          v-for="chip in filterChips"
          :key="'f-' + chip.key"
          class="lens-hd-chip lens-hd-chip--filter"
        >{{ chip.label }}</span>
      </div>
    </div>

    <!-- DP-A7: a link that named layers this reader cannot be shown says so,
         once, here. Silence was the bug: two of the four layers in a shared
         link simply did not appear and nothing on the screen admitted it. -->
    <p v-if="notice" class="lens-hd-notice" data-testid="lens-notice" role="status">{{ notice }}</p>

    <!-- P15-4's "What is this?" and DP-A6's "Copy link to this map": the
         panel's two quiet actions, on one row.

         Here rather than beside the Ask box because this is the calmer
         surface. Both are a Show in the P9-13 sense — `.blo-type-action`,
         not the `Start over` pill above, which is a different tier of promise.
         `@click.stop` for the same reason `Start over` has it: on a phone the
         whole header strip is the drawer's expand target. -->
    <div v-if="canWhatIsThis || canCopyLink" class="lens-hd-foot">
      <button
        v-if="canWhatIsThis"
        type="button"
        class="blo-type-action lens-hd-what"
        data-testid="lens-what-is-this"
        @click.stop="$emit('what-is-this')"
      >What is this?</button>

      <!-- DP-A6: the map now writes its whole state into the URL, so there is
           finally something worth copying — the layers, the weights, the
           filters, the limit and the frame. -->
      <button
        v-if="canCopyLink"
        type="button"
        class="blo-type-action lens-hd-copy"
        data-testid="lens-copy-link"
        :aria-label="copied ? 'Link copied' : 'Copy link to this map'"
        @click.stop="copyLink"
      >{{ copyLabel }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { ScoringFilter } from '@/types/mapTypes'
// DW-5: the chip shape has one home now, beside the function that builds it
// (`scoringChipsOf`) — it was declared here and rebuilt in `Map.vue`.
import type { ScoringChip } from '@/lib/lensHeader'

interface FilterChip {
  key: string
  label: string
}

const props = withDefaults(
  defineProps<{
    scoringChips: ScoringChip[]
    activeFilters: ScoringFilter[]
    limit: number | null
    /** Shown in the empty/no-query state, e.g. "BLO Livability Index". */
    defaultLayerName: string
    /**
     * MW-4: the DRAWN overlay layers, by name — points, lines, states.
     *
     * The headline used to be decided by scored county layers alone, so an old
     * deep link to `/?layers=internal-<point layer>` read "Showing BLO
     * Livability Index" over a view whose entire subject was the points on top
     * of it. A drawn layer registers nowhere in a scoring query; it has to be
     * passed in, and naming it is the fix. Optional and empty by default, so a
     * host that draws nothing renders exactly the header it did before.
     */
    pointLayerNames?: string[]
    /** Render the inline "▶ Walk through" CTA when there's a ranked result
     *  worth touring. Phase 4d cleanup makes the tour reachable on mobile
     *  (where RankingPanel is hidden) and discoverable when the panel is
     *  collapsed on desktop. */
    canWalkThrough?: boolean
    /**
     * DW-5: the two controls a PANE has no referent for, each defaulting to
     * the public map's answer so nothing about `/` changes.
     *
     * `Start over` resets the map AND the conversation AND the listings (it is
     * `Map.vue`'s nuclear reset); a library pane's map is one page's answer,
     * and there is nothing of that kind to reset. "What is this?" re-opens the
     * welcome overlay, which belongs to `/` — `PaneLens` has said so since
     * MW-4, and its spec pins that a pane offers neither.
     */
    canClear?: boolean
    canWhatIsThis?: boolean
    /**
     * DP-A6: offer "Copy link to this map".
     *
     * Off by default, unlike the two above: a pane's map is one page's
     * answer and the address bar belongs to the page, not to the pane, so
     * there is nothing there to copy. `/` opts in.
     */
    canCopyLink?: boolean
    /** DP-A6: the URL to copy. Omitted means "whatever the address bar says
     *  right now", which is what the public map writes to (`Map.vue`). */
    shareUrl?: string
    /** DP-A7: one line about what a link could not restore. */
    notice?: string
  }>(),
  { canClear: true, canWhatIsThis: true, canCopyLink: false, shareUrl: '', notice: '' },
)

defineEmits<{
  (e: 'clear'): void
  (e: 'walk-through'): void
  /** P15-4: re-open the welcome overlay. The host decides what that means;
   *  it does NOT clear the seen-flag, which records "has seen it" rather
   *  than "is hidden". */
  (e: 'what-is-this'): void
}>()

const filterChips = computed<FilterChip[]>(() =>
  props.activeFilters.map((f) => {
    let label = ''
    switch (f.operator) {
      case 'greater_than': label = `${f.layerId} > ${f.value}`; break
      case 'less_than':    label = `${f.layerId} < ${f.value}`; break
      case 'between':      label = `${f.layerId} ${f.value}–${f.max ?? '?'}`; break
      default:             label = `${f.layerId} ? ${f.value}`
    }
    return { key: `${f.layerId}-${f.operator}`, label }
  }),
)

const hasActiveQuery = computed(
  () => props.scoringChips.length > 0 || filterChips.value.length > 0 || props.limit != null,
)

/** MW-4: the drawn layers as one line. '' when nothing is drawn, which is
 *  what keeps the public map's resting header byte-for-byte what it was. */
const drawnNames = computed(() => (props.pointLayerNames ?? []).join(' · '))

/**
 * The resting headline: what is drawn, then the choropleth under it.
 *
 * Both, in that order, and not one or the other — on the public map an old
 * `?layers=internal-<point layer>` link really does leave the index on
 * underneath, so naming only the points would be the same kind of untruth in
 * the other direction. The points come first because they are what the reader
 * asked for.
 */
const showingLine = computed(() =>
  [...(props.pointLayerNames ?? []), props.defaultLayerName].filter(Boolean).join(' · '),
)

/**
 * Short label printed under "SHOWING".
 *
 * Strips the trailing redundant word so "Black Homeownership Rate" reads as
 * "Black Homeownership", and (DP-A9.6) the trailing publisher parenthetical
 * that made "Fixed broadband at 100/20 Mbps (FCC)" too long for any header
 * to hold — "(FCC)" is the catalog talking, and the Legend tab below carries
 * the full name for anyone who wants it.
 */
function shortenLayerName(name: string): string {
  return name
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s+(Rate|Index|Score|Count|Population|Average)$/i, '')
    .trim() || name.trim()
}

/** The measure being scored, shortened. Truncates when it must. */
const descriptorName = computed(() => {
  if (props.scoringChips.length === 0) return filterChips.value.length > 0 ? 'Filtered' : ''
  return shortenLayerName(props.scoringChips[0].name)
})

/** "+2" — how many more layers are in the score. Never truncated, because
 *  it is the part that says the headline is not the whole answer. */
const descriptorMore = computed(() =>
  props.scoringChips.length > 1 ? `+${props.scoringChips.length - 1}` : '',
)

const queryDescriptorFull = computed(() => {
  if (props.scoringChips.length === 0) return ''
  return props.scoringChips.map(c => c.name).join(' · ')
})

/**
 * DP-A6: copy the link to this map.
 *
 * The URL is read at click time rather than held in a prop, because the host
 * writes it with `router.replace` on every change and the address bar is
 * therefore the one reading that cannot be stale. `writeText` rejects when
 * the page is not focused and does not exist at all in a jsdom test, so both
 * are handled: the label says what happened either way.
 */
const copied = ref(false)
const copyFailed = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const copyLabel = computed(() => {
  if (copied.value) return 'Link copied'
  if (copyFailed.value) return "Couldn't copy — use the address bar"
  return 'Copy link to this map'
})

async function copyLink(): Promise<void> {
  const url = props.shareUrl || (typeof window !== 'undefined' ? window.location.href : '')
  if (!url) return
  if (copiedTimer) clearTimeout(copiedTimer)
  try {
    await navigator.clipboard.writeText(url)
    copied.value = true
    copyFailed.value = false
  } catch {
    copied.value = false
    copyFailed.value = true
  }
  copiedTimer = setTimeout(() => {
    copied.value = false
    copyFailed.value = false
    copiedTimer = null
  }, 2500)
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<style scoped>
.lens-hd {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-feature-settings: "tnum";
}

/* Empty state */
.lens-hd-empty {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.lens-hd-prefix {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: var(--blo-text-micro);
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}
.lens-hd-default {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 14px;
  font-weight: 600;
  color: var(--blo-ink, #111);
}

/* Active state */
.lens-hd-active-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.lens-hd-label {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: var(--blo-text-micro);
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
  flex-shrink: 0;
}
/* Concise query name — sits on its own row beneath the eyebrow so it
   has room without competing with the Clear button. Display font for
   prominence; the Legend tab below shows the full layer name. */
.lens-hd-descriptor {
  font-family: var(--blo-font-display, 'Fraunces', serif);
  font-size: 14px;
  font-weight: 600;
  color: var(--blo-ink, #111);
  line-height: 1.25;
  /* Truncate if a long custom-mix overflows, but the row above gives
     us full panel width so this rarely fires. */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* DP-A9.6: the name shrinks, the count does not. */
.lens-hd-descriptor {
  display: flex;
  align-items: baseline;
  gap: 5px;
}
.lens-hd-descriptor-name {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lens-hd-descriptor-more {
  flex: 0 0 auto;
  font-weight: 700;
  color: var(--blo-stone, #6b6560);
  font-feature-settings: "tnum";
}

/* DP-A7: what a link could not restore. Quiet but not hidden — it is the
   difference between a map that is missing two layers and a map that is
   lying about it. */
.lens-hd-notice {
  margin: 0;
  font-size: var(--blo-text-caption);
  line-height: 1.35;
  color: var(--blo-ink-soft, #2a2a2a);
}

/* DP-A6: the panel's two quiet actions share a row. */
.lens-hd-foot {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 12px;
}

/* MW-4: the drawn layers under the descriptor — the same row of information,
   one tier quieter, because the query is still what the panel is about. */
.lens-hd-drawn {
  font-size: var(--blo-text-caption);
  color: var(--blo-ink-soft, #2a2a2a);
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.lens-hd-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lens-hd-walk {
  background: var(--blo-green-deep, #1f7a2e);
  color: white;
  border: 1px solid var(--blo-green-deep, #1f7a2e);
  border-radius: 999px;
  font-size: var(--blo-text-micro);
  font-weight: 600;
  padding: 3px 10px;
  cursor: pointer;
  letter-spacing: 0.02em;
}
.lens-hd-walk:hover {
  background: var(--blo-ink, #111);
  border-color: var(--blo-ink, #111);
}

/* P15-4. Reset only what a <button> brings that a text action must not:
   the UA's own font family, chrome and padding. Size, weight and colour
   stay `.blo-type-action`'s — restating them here would win on scoped
   specificity and quietly opt this control out of the vocabulary it wears.
   `align-self` keeps the hit area to the words in a column that stretches
   its children full width. */
.lens-hd-what,
.lens-hd-copy {
  align-self: flex-start;
  font-family: inherit;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-align: left;
}
.lens-hd-what:hover,
.lens-hd-copy:hover {
  text-decoration: underline;
}

.lens-hd-clear {
  background: transparent;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  font-size: var(--blo-text-micro);
  padding: 2px 8px;
  color: var(--blo-stone, #6b6560);
  cursor: pointer;
  flex-shrink: 0;
}
.lens-hd-clear:hover {
  color: var(--blo-ink, #111);
  border-color: var(--blo-stone-soft, #9a948e);
}

.lens-hd-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
}

/* Mobile: chips don't wrap or truncate — they scroll horizontally with a
   fade-mask hint on the right edge. Keeps every chip's full layer name
   readable in the peek state where vertical space is precious. */
@media (max-width: 768px) {
  .lens-hd-chips {
    flex-wrap: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
    padding-right: 14px;
    mask-image: linear-gradient(to right, black calc(100% - 24px), transparent 100%);
    -webkit-mask-image: linear-gradient(to right, black calc(100% - 24px), transparent 100%);
    scrollbar-width: none;
  }
  .lens-hd-chips::-webkit-scrollbar {
    display: none;
  }
}

.lens-hd-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  font-size: 11px;
  border-radius: 999px;
  white-space: nowrap;
  font-feature-settings: "tnum";
}

.lens-hd-chip--scoring {
  background: var(--blo-green-soft, rgba(55, 179, 74, 0.12));
  color: var(--blo-green-deep, #1f7a2e);
  border: 1px solid var(--blo-green-soft, rgba(55, 179, 74, 0.24));
}

.lens-hd-chip--filter {
  background: white;
  color: var(--blo-ink-soft, #2a2a2a);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--blo-text-micro);
}

.lens-hd-chip--limit {
  background: var(--blo-ink, #111);
  color: white;
  font-weight: 600;
}

.lens-hd-arrow {
  font-weight: 700;
}
.lens-hd-arrow.dir-lower {
  color: var(--blo-stone, #6b6560);
}
</style>

<template>
  <!-- Nothing at all for a reader with no session, and nothing while the two
       reads are still in flight: "Not working in a set" that flips to
       "Working in Infrastructure access" a beat later is DP-A9.11's "Log in"
       flash with different words. -->
  <div
    v-if="internalUser && ready"
    ref="root"
    class="current-set-bar"
    :class="{ 'current-set-bar--slim': slim }"
    :data-testid="testid"
    role="group"
    aria-label="The set you are working in"
  >
    <!-- STATE 3 (first, because it is the narrowest): no set, but this
         surface has a map with something on it. The scratch IS the context,
         so the bar names it rather than pretending there is none. Over a
         map there is one line for all of it, and saving is in the picker. -->
    <p v-if="showScratch && !tight" class="csb-line" :data-testid="`${testid}-scratch`">
      <span class="csb-label">This map, not saved to a set</span>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <span class="csb-holds" :data-testid="`${testid}-count`">{{ scratchHolds }}</span>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <button
        type="button"
        class="blo-act"
        :data-testid="`${testid}-save-draft`"
        :disabled="busy"
        @click="saveAsDraft"
      >{{ busy ? 'Saving…' : 'Save as a private set' }}</button>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <button
        type="button"
        class="blo-act"
        :data-testid="`${testid}-pick`"
        :aria-expanded="pickerOpen"
        @click="togglePicker"
      >Work in a set ▾</button>
    </p>

    <!-- STATE 1, over a map: two lines. Where the next Add goes, and the way
         to it. Changing or leaving is behind the "⋯". -->
    <template v-else-if="current && tight">
      <p class="csb-compact" :data-testid="`${testid}-working`">
        <span class="csb-compact-name" :title="compactTip">
          <span class="csb-label">Working in </span>
          <strong class="csb-name" :data-testid="`${testid}-name`">{{ current.name }}</strong>
        </span>
        <button
          type="button"
          class="blo-act csb-more"
          :data-testid="`${testid}-more`"
          :aria-expanded="moreOpen"
          aria-label="Change or leave this set"
          title="Change or leave this set"
          @click="toggleMore"
        >⋯</button>
      </p>
      <p class="csb-line">
        <template v-if="marked">
          <RouterLink class="blo-type-action" :data-testid="`${testid}-marked`" :to="marked.to">{{ marked.label }}</RouterLink>
          <span class="csb-sep" aria-hidden="true"> · </span>
        </template>
        <RouterLink class="blo-type-action" :data-testid="`${testid}-open`" :to="setWorkspaceHref(current.slug)">
          Open set
        </RouterLink>
      </p>
    </template>

    <!-- STATE 1: working in a set. Go (Open set), Show (Change), and the way
         out (Leave set) — P9-13's grammar, in that order. -->
    <p v-else-if="current" class="csb-line" :data-testid="`${testid}-working`">
      <!-- The trailing space is load-bearing: Vue's whitespace condensing
           drops the newline between these two elements, and "Working
           inInfrastructure access" is what a copy-paste and a screen reader
           would otherwise get. A text node that is not whitespace-only
           keeps its spaces. -->
      <span class="csb-label">Working in </span>
      <strong class="csb-name" :data-testid="`${testid}-name`">{{ current.name }}</strong>
      <!-- The pill goes after a separator rather than against the name, so a
           PUBLISHED set (which has no pill) reads as the exact line the
           design specifies and a draft reads as that line plus one word. -->
      <template v-if="pill">
        <span class="csb-sep" aria-hidden="true"> · </span>
        <span class="csb-pill" :data-testid="`${testid}-pill`">{{ pill }}</span>
      </template>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <span class="csb-holds" :data-testid="`${testid}-holds`">{{ holds }}</span>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <template v-if="marked">
        <RouterLink class="blo-type-action" :data-testid="`${testid}-marked`" :to="marked.to">{{ marked.label }}</RouterLink>
        <span class="csb-sep" aria-hidden="true"> · </span>
      </template>
      <RouterLink class="blo-type-action" :data-testid="`${testid}-open`" :to="setWorkspaceHref(current.slug)">
        Open set
      </RouterLink>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <button
        type="button"
        class="blo-act"
        :data-testid="`${testid}-change`"
        :aria-expanded="pickerOpen"
        @click="togglePicker"
      >Change</button>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <button
        type="button"
        class="blo-act"
        :data-testid="`${testid}-done`"
        :disabled="busy"
        @click="done"
      >Leave set</button>
    </p>

    <!-- STATE 2: no set and nothing to start one from. -->
    <p v-else class="csb-line" :data-testid="`${testid}-none`" :title="tight ? why : undefined">
      <span class="csb-label">Not working in a set</span>
      <span class="csb-sep" aria-hidden="true"> · </span>
      <button
        type="button"
        class="blo-act"
        :data-testid="`${testid}-pick`"
        :aria-expanded="pickerOpen"
        @click="togglePicker"
      >Choose a set ▾</button>
      <!-- Only where there IS something to start from: a dataset page, a map
           with layers on. A button that would make an empty set is a button
           that teaches a reader the feature does nothing. -->
      <template v-if="startFrom && !tight">
        <span class="csb-sep" aria-hidden="true"> · </span>
        <button
          type="button"
          class="blo-act"
          :data-testid="`${testid}-start`"
          :disabled="busy"
          @click="start"
        >{{ busy ? 'Starting…' : 'Start a set from this page (private draft)' }}</button>
      </template>
    </p>

    <!-- What being in a set changes, and what choosing one is for. -->
    <p v-if="why && !tight" class="csb-why blo-type-meta" :data-testid="`${testid}-why`">{{ why }}</p>

    <!-- What opens from the line. In the flow over a map; under the line,
         over the page, where the line shares a row with the page's title. -->
    <div v-if="pickerOpen || (current && tight && moreOpen)" class="csb-drop">
      <div v-if="current && tight && moreOpen" class="csb-menu" :data-testid="`${testid}-menu`">
        <p class="csb-why" :data-testid="`${testid}-why`">{{ why }}</p>
        <button
          type="button"
          class="blo-act"
          :data-testid="`${testid}-change`"
          :aria-expanded="pickerOpen"
          @click="togglePicker"
        >Change</button>
        <button
          type="button"
          class="blo-act"
          :data-testid="`${testid}-done`"
          :disabled="busy"
          @click="done"
        >Leave set</button>
      </div>
    <!-- The picker. One per surface, shared by every Add control on it — see
         `useCurrentSet`'s `openPicker`. Published sets and the reader's own
         drafts, which is exactly what the list route returns. -->
    <div v-if="pickerOpen" class="csb-picker" :data-testid="`${testid}-picker`">
      <p v-if="options.length === 0" class="csb-empty blo-type-meta" :data-testid="`${testid}-picker-empty`">
        You have no sets yet.
      </p>
      <ul v-else class="csb-options">
        <li v-for="row in options" :key="row.slug">
          <button
            type="button"
            class="csb-option"
            data-testid="current-set-option"
            :aria-current="row.slug === currentSlug ? 'true' : undefined"
            @click="pick(row.slug)"
          >
            <span class="csb-option-name">{{ row.name }}</span>
            <span v-if="statusPill(row)" class="csb-pill">{{ statusPill(row) }}</span>
            <span class="blo-type-meta">{{ holdsLine(row) }}</span>
          </button>
        </li>
      </ul>
      <!-- A picker with nothing in it still has to lead somewhere, and
           "start one" is the answer on every surface that has something to
           start from. -->
      <button
        v-if="startFrom"
        type="button"
        class="blo-act csb-picker-start"
        :data-testid="`${testid}-picker-start`"
        :disabled="busy"
        @click="start"
      >Start a set from this page (private draft)</button>
    </div>
    </div>

    <!-- One line, where the control was. Every refusal here is somebody's
         press that did not take, so it is said out loud rather than logged. -->
    <p v-if="note" class="csb-note blo-type-meta" role="status" :data-testid="`${testid}-note`">{{ note }}</p>
    <p v-if="error" class="csb-error blo-type-meta" role="alert" :data-testid="`${testid}-error`">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
/**
 * One slim line saying which set you are working in (DP-B5).
 *
 * Three states and no more:
 *
 *  - **Working in a set** — the name, what it holds, and Go/Show/Write:
 *    *Open set · Change · Leave set*.
 *  - **Not working in a set** — *Choose a set ▾*, plus *Start a set from this
 *    page* where there is something to start from.
 *  - **This map, not saved to a set** (DP-B4; "the scratch" in the code) — on
 *    a map surface with layers on and no set chosen: *… · 3 layers · Save as
 *    a private set · Work in a set ▾*.
 *
 * None of its controls is filled: it is chrome on somebody else's screen, and
 * the main job there is never this.
 *
 * ## Where it sits
 *
 *  - the finder and the entry page: `slim`, at the end of the title row (or
 *    of the row with the way back), so the page's own name is read first.
 *  - every PANE: the first row of `PaneLens`, which is what each of the six
 *    pane hosts mounts in `MapPane`'s overlay slot — so the bar reaches all
 *    of them without editing six views, and it sits where the reader already
 *    reads "what this map is showing".
 *  - the public map: under the Lens HEADER, not in the Layers tab. The
 *    header slot is rendered whichever tab is active; the Layers tab is one
 *    of three, so a bar in there would be invisible two thirds of the time —
 *    and "which set am I working in" is a question about the whole surface,
 *    which is exactly what the header answers.
 *
 * ## Why it renders nothing when logged out
 *
 * It ships in the public map's chunk, and the public map has no sets. The
 * `v-if` is on the session, so the logged-out panel gains not so much as a
 * wrapper element.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { useCurrentSet } from '@/composables/useCurrentSet'
import { holdsLine, setWorkspaceHref, statusPill, type SetFraming } from '@/lib/workingSets'
import { friendlyError } from '@/lib/errors'
import { placesCount, placesSet } from '@/lib/selections'

/** What "Start a set from this page" would make. */
export interface StartFromThisPage {
  /** The name to prefill — what this page is about, in the reader's words. */
  name: string
  datasets?: string[]
  layers?: string[]
  framing?: SetFraming | null
  purpose?: string
}

const props = withDefaults(
  defineProps<{
    /**
     * What a set started here would hold. Null (the default) on a surface
     * with nothing to start from — a finder with nothing selected — and the
     * control is simply absent there.
     */
    startFrom?: StartFromThisPage | null
    /**
     * DP-B4: how many layers this surface's map is drawing.
     *
     * Non-zero turns on the scratch state, and only when no set is chosen: a
     * reader who IS in a set is told about the set, because that is the
     * context their next Add will land in. The scratch keeps being written
     * either way — see `useScratch`.
     */
    scratchLayers?: number
    /** Two lines while working in a set and one while not, for a panel that
     *  covers a map: the rest is on hover. */
    compact?: boolean
    /** The same words on ONE line, for the end of a page's title row: it must
     *  not push the title down, so what it opens hangs under it. */
    slim?: boolean
    testid?: string
  }>(),
  { startFrom: null, scratchLayers: 0, compact: false, slim: false, testid: 'current-set-bar' },
)

const emit = defineEmits<{
  /** A draft was made from this surface — the host clears its scratch and
   *  may say where the draft went. */
  (e: 'draft-made', slug: string): void
}>()

const { internalUser } = useAuth()
const {
  current,
  currentSlug,
  options,
  ready,
  pickerOpen,
  openPicker,
  closePicker,
  load,
  choose,
  clear,
  startFromThis,
} = useCurrentSet()

const busy = ref(false)
const note = ref('')
const error = ref('')

const root = ref<HTMLElement | null>(null)

/** Slim, the menu hangs over the page, so it goes when the reader does:
 *  a press anywhere else, or Escape. */
function closeAll(): void {
  moreOpen.value = false
  if (pickerOpen.value) closePicker()
}
function onOutside(event: Event): void {
  if (props.slim && !root.value?.contains(event.target as Node)) closeAll()
}
function onEscape(event: KeyboardEvent): void {
  if (props.slim && event.key === 'Escape') closeAll()
}

onMounted(() => {
  void load()
  document.addEventListener('pointerdown', onOutside)
  document.addEventListener('keydown', onEscape)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside)
  document.removeEventListener('keydown', onEscape)
})

const holds = computed(() => (current.value ? holdsLine(current.value) : ''))
const pill = computed(() => (current.value ? statusPill(current.value) : ''))

/** How many counties are marked in it, and the way to them. */
const marked = computed(() => {
  const n = placesCount.value
  if (!n || !current.value || placesSet.value?.slug !== current.value.slug) return null
  return {
    label: `${n.toLocaleString()} marked ${n === 1 ? 'place' : 'places'}`,
    to: `${setWorkspaceHref(current.value.slug)}?tab=places`,
  }
})

/** The scratch state: a map with something on it and no set chosen. */
const showScratch = computed(() => !current.value && props.scratchLayers > 0)
const scratchHolds = computed(
  () => `${props.scratchLayers} ${props.scratchLayers === 1 ? 'layer' : 'layers'}`,
)

/** Both short shapes leave the same things to the hover and the "⋯". */
const tight = computed(() => props.compact || props.slim)

const why = computed(() => {
  if (current.value) return 'Anything you add goes into this set.'
  if (tight.value && props.startFrom) return 'Choose a set to collect datasets and layers as you go, or start one from what is on this page.'
  return showScratch.value ? '' : 'Choose a set to collect datasets and layers as you go.'
})

/** Compact: what the two lines leave out, on hover. */
const compactTip = computed(() =>
  current.value ? [current.value.name, pill.value, holds.value].filter(Boolean).join(' · ') + `. ${why.value}` : '',
)

const moreOpen = ref(false)
function toggleMore(): void {
  moreOpen.value = !moreOpen.value
  // The picker is opened from in here, so it does not outlive it.
  if (!moreOpen.value) closePicker()
}

function togglePicker(): void {
  error.value = ''
  if (pickerOpen.value) closePicker()
  else openPicker()
}

async function pick(slug: string): Promise<void> {
  error.value = ''
  busy.value = true
  try {
    const ok = await choose(slug)
    closePicker()
    moreOpen.value = false
    // Not an error to show as one: nothing the reader did failed, and the
    // honest thing is to say the choice will not be remembered.
    note.value = ok ? '' : 'Your current set could not be remembered, so you will have to choose it again next time.'
  } catch (err) {
    error.value = friendlyError(err, 'That set could not be chosen.')
  } finally {
    busy.value = false
  }
}

async function done(): Promise<void> {
  error.value = ''
  busy.value = true
  try {
    await clear()
    note.value = ''
    moreOpen.value = false
  } catch (err) {
    error.value = friendlyError(err, 'That could not be changed.')
  } finally {
    busy.value = false
  }
}

/** Start a draft from what is on this page, and work in it. */
async function start(): Promise<void> {
  const from = props.startFrom
  if (!from || busy.value) return
  error.value = ''
  busy.value = true
  try {
    const draft = await startFromThis(from)
    closePicker()
    note.value = `Started ${draft.name} as a private draft`
    emit('draft-made', draft.slug)
  } catch (err) {
    error.value = friendlyError(err, 'That set could not be started.')
  } finally {
    busy.value = false
  }
}

/** "Save as a private set" from the scratch state — the same creation path, so a
 *  scratch and a "Start a set from this page" produce the same kind of
 *  object, and the host is told so it can forget the scratch. */
const saveAsDraft = start
</script>

<style scoped>
/* One slim line. It is page chrome on three surfaces and panel chrome on
   two, so it brings its own rule and no box: a border here would draw a
   second frame inside the Lens and inside the pane's overlay. */
.current-set-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--blo-text-meta);
  color: var(--blo-ink-soft, #5c564e);
}

.csb-drop {
  display: contents;
}

.current-set-bar--slim {
  position: relative;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  min-width: 0;
}

/* The name gives way before the controls beside it do. */
.current-set-bar--slim .csb-compact {
  order: 2;
}

.current-set-bar--slim .csb-compact-name {
  max-width: 22rem;
}

.current-set-bar--slim .csb-line {
  order: 3;
  align-items: center;
}

.current-set-bar--slim .csb-drop {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: max-content;
  max-width: min(24rem, calc(100vw - 2 * var(--blo-page-gutter, 20px)));
}

.current-set-bar--slim .csb-menu,
.current-set-bar--slim .csb-picker {
  padding: 8px 10px;
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
  box-shadow: var(--blo-shadow-panel);
}

.current-set-bar--slim .csb-note,
.current-set-bar--slim .csb-error {
  order: 4;
  flex: 1 1 100%;
}

@media (max-width: 640px) {
  .current-set-bar--slim {
    width: 100%;
  }

  .current-set-bar--slim .csb-compact {
    flex: 1 1 auto;
    min-width: 0;
  }

  .current-set-bar--slim .csb-drop {
    left: 0;
    right: 0;
    width: auto;
  }
}

/* The separator is a text node with its own spaces (" · ") rather than a bare
   "·" leaning on `gap`: Vue's whitespace condensing drops the newlines
   between these elements, so a bare glyph would make the line read
   "This map·3 layers·Save as a private set" to anything that takes the text — a
   screen reader, a copy-paste, a test. The gap is then only the slack
   between a word and a button. */
.csb-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.2rem;
  margin: 0;
}

.csb-compact {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}

.csb-compact-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.csb-more {
  flex: 0 0 auto;
  padding: 0 8px;
  font-weight: 700;
}

.csb-menu {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.csb-menu .csb-why {
  flex: 1 1 100%;
}

.csb-label {
  color: var(--blo-stone, #6b6560);
}

.csb-name {
  color: var(--blo-ink, #111);
  overflow-wrap: anywhere;
}

.csb-holds {
  font-feature-settings: "tnum";
}

.csb-sep {
  color: var(--blo-cream-divider, #e0d9ca);
}

.csb-pill {
  padding: 0 5px;
  font-size: var(--blo-text-eyebrow);
  line-height: 1.6;
  color: var(--blo-ink-soft, #5c564e);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  white-space: nowrap;
}

/* The picker drops under the line rather than over it: the bar is the first
   row of a page on three surfaces, and an absolutely positioned panel there
   would cover the page's own title. */
.csb-picker {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 6px 8px;
  background: var(--blo-cream, #f7f4ee);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
  max-height: 14rem;
  overflow-y: auto;
}

.csb-options {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 2px;
  width: 100%;
}

.csb-option {
  display: flex;
  align-items: baseline;
  gap: 0.4rem;
  width: 100%;
  padding: 2px 4px;
  font: inherit;
  font-size: var(--blo-text-meta);
  text-align: left;
  color: var(--blo-ink, #111);
  background: none;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.csb-option:hover {
  background: rgba(0, 0, 0, 0.05);
}

.csb-option[aria-current="true"] .csb-option-name {
  font-weight: 600;
}

.csb-option-name {
  overflow-wrap: anywhere;
}

.csb-empty {
  margin: 0;
}

.csb-note {
  margin: 0;
}

.csb-why {
  margin: 0;
}

.csb-error {
  margin: 0;
  color: var(--blo-orange-deep, #e65100);
}
</style>

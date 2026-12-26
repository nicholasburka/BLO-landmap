<template>
  <section class="set-datasets" data-testid="set-datasets">
    <!-- One open dataset, in place. The list stays behind it in history, so
         Back closes this rather than leaving the set (P11-6). -->
    <template v-if="open">
      <p class="open-head">
        <button type="button" class="blo-act" data-testid="dataset-close" @click="close">
          ← {{ setName }}
        </button>
        <span class="open-name" data-testid="dataset-open-name">{{ openTitle }}</span>
      </p>
      <DatasetView embedded :host-map="hostMap ?? true" :slug="open" :extra-columns="extraColumns" @shown="emit('shown', $event)" />
    </template>

    <template v-else>
      <p v-if="!members.length && !missing.length" class="state-note" data-testid="datasets-empty">
        Nothing in this set yet. Add the datasets and sources that bear on it, and they will be here.
      </p>

      <ul v-else class="d-list">
        <li v-for="(member, index) in members" :key="member.slug" class="d-row" data-testid="dataset-row">
          <span class="d-main">
            <span class="d-name">{{ member.title }}</span>
            <span class="d-meta">
              {{ member.kind === 'dataset' ? 'in our archive' : 'external source' }}
              <template v-if="member.status && member.status !== 'published'"> · {{ standingOf(member.status) }}</template>
            </span>
          </span>
          <span class="d-acts">
            <!-- DP-A1: re-adding appends, so the only order a reader can get
                 by adding and removing is the order they happened to do it
                 in. Two Shows, free and reversible on the server's copy. -->
            <template v-if="members.length > 1">
              <button
                type="button"
                class="blo-act d-move"
                :disabled="index === 0 || !!saving"
                :aria-label="`Move ${member.title} up`"
                :data-testid="`dataset-up-${member.slug}`"
                @click="move(index, -1)"
              >↑</button>
              <button
                type="button"
                class="blo-act d-move"
                :disabled="index === members.length - 1 || !!saving"
                :aria-label="`Move ${member.title} down`"
                :data-testid="`dataset-down-${member.slug}`"
                @click="move(index, 1)"
              >↓</button>
            </template>
            <button
              v-if="member.kind === 'dataset'"
              type="button"
              class="blo-act"
              :data-testid="`dataset-open-${member.slug}`"
              @click="openOne(member.slug)"
            >
              Open
            </button>
            <!-- A source we point at but do not hold has no rows to open. Say
                 what it is instead of offering a button that cannot work. -->
            <RouterLink v-else :to="`/library/${member.slug}`" class="blo-act" data-testid="dataset-source">
              Where it lives
            </RouterLink>
            <!-- P14-6: takes it out of the SET. Nothing leaves the library.
                 DP-A2: it DOES take the dataset's layer off the map, which is
                 a visible consequence on a single click — so it asks once,
                 and the Undo below stands for a minute afterwards. -->
            <template v-if="removing === member.slug">
              <span class="blo-type-unavailable d-ask" :data-testid="`dataset-remove-ask-${member.slug}`">
                Remove “{{ member.title }}” from this set? Its layer leaves the map; indexes stay.
              </span>
              <button
                type="button"
                class="blo-act blo-act--write"
                :disabled="!!saving"
                :data-testid="`dataset-remove-confirm-${member.slug}`"
                @click="removeOne(member.slug, member.title)"
              >{{ saving === member.slug ? 'Removing…' : 'Remove it' }}</button>
              <button
                type="button"
                class="blo-act"
                :data-testid="`dataset-remove-cancel-${member.slug}`"
                @click="removing = ''"
              >Keep it</button>
            </template>
            <button
              v-else
              type="button"
              class="blo-act"
              :disabled="!!saving"
              :data-testid="`dataset-remove-${member.slug}`"
              @click="askRemove(member.slug)"
            >Remove</button>
          </span>
        </li>

        <!-- P6-23's rule: a set that names something the library lost says so,
             rather than quietly being a shorter set. -->
        <li v-for="slug in missing" :key="slug" class="d-row d-missing" data-testid="dataset-missing">
          <span class="d-main">
            <span class="d-name">{{ slug }}</span>
            <span class="d-meta">named by this set, not in the library any more</span>
          </span>
        </li>
      </ul>

      <!-- DP-A1/DP-A2: one line for what the change did, where the row was.
           A live region, because the consequence a reader most needs told
           about — the layer going on or off the map — is on another tab. The
           Undo sits in it rather than in a toast somewhere else on screen. -->
      <p v-if="feedback" class="d-feedback" role="status" data-testid="dataset-feedback">
        {{ feedback }}
        <button
          v-if="undoable"
          type="button"
          class="blo-act"
          :disabled="!!saving"
          data-testid="dataset-undo"
          @click="undo"
        >{{ saving === UNDO_BUSY ? 'Putting it back…' : 'Undo' }}</button>
      </p>

      <!-- P14-6: the control the product never had. `updateWorkingSet` has
           been written since phase 5 with no caller anywhere. -->
      <p class="add-row">
        <button
          type="button"
          class="blo-act blo-act--lg"
          :class="{ 'blo-act--write': addFirst && !adding && !removing }"
          :aria-expanded="adding"
          data-testid="dataset-add-open"
          @click="openAdd"
        >
          {{ adding ? 'Never mind' : 'Add a dataset…' }}
        </button>
      </p>

      <!-- DP-C3 placement 3: the same browser the map and the pane use, in
           pick mode. This was a bare `<select>` of 200-odd titles in one
           alphabetical run — no subject, no shape, no vintage, and nothing
           about a dataset but its name. -->
      <div v-if="adding" class="add-panel" data-testid="dataset-add-panel">
        <span v-if="choicesLoading" class="blo-type-meta">Reading the library…</span>
        <span v-else-if="!available.length" class="blo-type-meta" data-testid="dataset-add-exhausted">
          This set already has every dataset in the library.
        </span>
        <LayerBrowser
          v-else
          surface="set-add"
          density="full"
          search-label="Search the library"
          :pick-label="saving ? 'Adding…' : 'Add it'"
          mode="pick"
          :can-add="false"
          :layers="addRows"
          data-testid="dataset-add-browser"
          @pick="addPicked"
        />
      </div>

      <p v-if="changeError" class="state-note error" data-testid="dataset-change-error">{{ changeError }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
/**
 * What a working set is made of (P11-6).
 *
 * This lived on another page — `/datasets?workingSet=<slug>` — so seeing what
 * was in a set meant leaving the set. That is the navigability complaint in
 * one sentence, and it is why this is a tab.
 *
 * Opening one renders the explorer in place and puts `&open=<slug>` on the
 * URL, so Back closes the dataset and returns to the list instead of leaving
 * the workspace. The standalone page stays and keeps working: it is what the
 * set's progress line counts, and the two must not disagree.
 *
 * **DP-A1/DP-A2 — a change to the membership is a change to the map.**
 * `updateWorkingSet` adopts `internal-<slug>` for every dataset that draws and
 * drops it when the dataset leaves (server-side, so the page and the chat
 * agree). That makes Add and Remove something other than list edits: a Remove
 * takes a layer off the map and the layer count down, and the reader doing it
 * is looking at a list, not at the map. So:
 *
 *  - every change emits `changed`, and the HOST re-reads the set rather than
 *    this patching a local copy — the server owns the anchor rule and the
 *    order it stores members in;
 *  - every change says, in one line, what happened to the layers, because the
 *    consequence is on a tab the reader cannot see;
 *  - a Remove asks first and can be undone for a minute. It was one click with
 *    no confirm and no way back, which for a control that silently repaints a
 *    map is the wrong shape (P9-13: a Write leaves a mark).
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { reportedLayers, updateWorkingSet, type WorkingSetUpdate } from '@/lib/workingSets'
import { fetchCatalog, type CatalogEntry } from '@/lib/libraryCatalog'
import { friendlyError } from '@/lib/errors'
import DatasetView, { type DatasetHostMap } from '@/views/DatasetView.vue'
import LayerBrowser from '@/components/LayerBrowser.vue'
import type { WorkingSetMember } from '@/lib/workingSets'
import type { JoinedColumn } from '@/lib/countyJoin'
import { SET_OPEN_KEY } from '@/lib/views'
import { topicFor } from '@/config/taxonomy'
import { rowDatesOf, type RowLayerKind } from '@/lib/layerRow'
import type { BrowserLayer } from '@/lib/layerBrowser'

const props = defineProps<{
  members: WorkingSetMember[]
  missing: string[]
  /** For the back control: "← Memphis redevelopment" says where it goes. */
  setName: string
  /** The set's derived columns, joined onto whatever table is opened. */
  extraColumns?: JoinedColumn[]
  /** The set's slug, for the two controls that change what it holds (P14-6). */
  slug: string
  /**
   * MW-2: the host's own pane (a working set's `useShowOnMap`), passed
   * straight through to the dataset it opens — so a row's "Show on map"
   * drives THAT pane rather than a second one hidden behind this list.
   * Absent, the opened dataset still offers no pane of its own (`true`): a
   * host that embeds this without wiring a delegate gets the old, silent
   * suppression rather than a dead button.
   */
  hostMap?: DatasetHostMap
  /** Adding is the main job on this screen, so it is the filled control. Not
   *  on a draft, whose header already fills Publish. */
  addFirst?: boolean
}>()

const emit = defineEmits<{
  shown: [payload: { geoIds: string[]; rows: number; total: number; loading: boolean }]
  /** The membership changed — the host refetches rather than guessing. */
  changed: []
}>()

const route = useRoute()
const router = useRouter()

// --- P14-6: changing what the set holds ------------------------------------
//
// `updateWorkingSet` has existed since phase 5 with NO caller in any view, so
// adding a dataset to a set was impossible from the product — not merely
// from a conversation. The endpoint replaces the list, so every control here
// sends the whole membership rather than a delta.

/** DP-A2: how long an Undo stands. A minute is long enough to notice the map
 *  change on another tab and come back; much longer and the offer outlives
 *  the decision it is about. */
const UNDO_MS = 60_000

/** `saving` while an Undo is in flight. Not a member slug — the row it would
 *  name is not on screen any more. */
const UNDO_BUSY = ' undo'

const adding = ref(false)

/** The catalog's stored code, in the words the rest of the library uses. */
function standingOf(status: string): string {
  return status === 'needs-cataloging' ? 'to file' : status
}
const choices = ref<CatalogEntry[]>([])
const choicesLoading = ref(false)
const saving = ref('')
const changeError = ref('')

/** DP-A2: the member whose removal is being confirmed, or ''. */
const removing = ref('')

/** DP-A1: what the last change did, in one sentence. */
const feedback = ref('')

/** DP-A2: the membership to put back, and what to call it, while the Undo
 *  stands. Null whenever there is nothing to undo — which is after an add, a
 *  reorder, a minute, or an Undo of its own. */
const undoable = ref<{ datasets: string[]; title: string } | null>(null)

let undoTimer: ReturnType<typeof setTimeout> | undefined
// P7-11's lesson: detached work outliving the component that armed it is what
// a flaky suite is made of. A 60s timer is a long time to leave one running.
onBeforeUnmount(() => clearTimeout(undoTimer))

function forgetUndo(): void {
  clearTimeout(undoTimer)
  undoable.value = null
}

/** Everything dataset-shaped the library holds that this set does not. */
const available = computed(() => {
  const held = new Set(props.members.map(m => m.slug))
  return choices.value.filter(entry => !held.has(entry.slug))
})

/**
 * P6-2's shapes in the geometry vocabulary the browser's chips speak.
 *
 * Only the three that ARE a geography translate. `areas` and `records` are
 * real shapes and neither is County, Points, Lines or State — so they carry
 * no geometry word rather than a plausible one, which is P6-19's rule and the
 * reason the chips are built from what is present.
 */
const GEOMETRY_OF_SHAPE: Record<string, { geometry: string; kind: RowLayerKind }> = {
  statistics: { geometry: 'county', kind: 'scored' },
  points: { geometry: 'point', kind: 'point' },
  lines: { geometry: 'line', kind: 'line' },
}

/**
 * The library's addable datasets as browser rows (DP-C3).
 *
 * Fed from the CATALOG rather than from a map's manifest, because this picker
 * adds a DATASET to a set and a set can hold one that draws nothing. Every
 * field the browser groups, searches and chips on is already on a catalog
 * row: `topicFor(category, tags)` is the same derivation the finder and the
 * entry pages use, `dates` is the server's own fold, and `organizationLabel`
 * is the publisher in a word.
 *
 * No measures nest here: a catalog row carries `measureCount` but not the
 * measures themselves, and inventing names for them would be worse than
 * letting the dataset stand for its own columns — which it does, since adding
 * the dataset brings its whole layer block with it (DP-A1's adoption).
 */
const addRows = computed<BrowserLayer[]>(() =>
  available.value.map(entry => {
    const shape = entry.shape ? GEOMETRY_OF_SHAPE[entry.shape] : undefined
    return {
      row: {
        id: entry.slug,
        name: entry.title,
        geometry: shape?.geometry,
        ...rowDatesOf({ dates: entry.dates }),
        source: entry.organizationLabel || entry.organization || '',
        aboutHref: `/library/${entry.slug}`,
        kind: shape?.kind ?? 'scored',
      },
      topic: topicFor(entry.category, entry.tags),
      unit: entry.shapeLabel,
    }
  }),
)

async function openAdd(): Promise<void> {
  adding.value = !adding.value
  if (!adding.value || choices.value.length || choicesLoading.value) return
  choicesLoading.value = true
  changeError.value = ''
  try {
    choices.value = await fetchCatalog({ kind: 'dataset' })
  } catch (err) {
    changeError.value = friendlyError(err, 'The library could not be read.')
  } finally {
    choicesLoading.value = false
  }
}

/**
 * Send the whole membership, and report what the server did with it.
 *
 * Returns the server's answer so each caller can say its own sentence —
 * `null` when the change did not save, which is the one case nothing is
 * claimed about the map.
 */
async function replaceMembers(datasets: string[], busy: string): Promise<WorkingSetUpdate | null> {
  if (saving.value) return null
  saving.value = busy
  changeError.value = ''
  try {
    const result = await updateWorkingSet(props.slug, { datasets })
    emit('changed')
    return result ?? null
  } catch (err) {
    changeError.value = friendlyError(err, 'That change could not be saved.')
    return null
  } finally {
    saving.value = ''
  }
}

function held(): string[] {
  return props.members.map(m => m.slug)
}

/**
 * "its layer is on the map", for however many layers it turned out to be.
 *
 * `null` layers means the server said nothing about them — a summary that
 * predates adoption, or a body this could not read — and then the sentence
 * claims nothing, because a reader told "its layer is on the map" about a
 * dataset that draws nothing has been lied to.
 */
function layerClause(layers: string[] | null, tense: 'on' | 'off'): string {
  if (!layers || !layers.length) return ''
  const one = layers.length === 1
  const subject = one ? 'its layer' : `its ${layers.length} layers`
  if (tense === 'on') return ` · ${subject} ${one ? 'is' : 'are'} on the map`
  return ` · ${subject} left the map`
}

function titleOf(slug: string): string {
  return props.members.find(m => m.slug === slug)?.title ?? choices.value.find(c => c.slug === slug)?.title ?? slug
}

/**
 * DP-C3: a row was picked.
 *
 * `parent` first, because the browser's contract is that picking a MEASURE
 * adds the measure and its dataset — and here the thing a set holds is the
 * dataset, so a measure resolves to the row it is nested under. No measures
 * are listed in this picker today (`addRows`), which makes the fallback the
 * usual path and not a guess.
 */
async function addPicked(layer: BrowserLayer): Promise<void> {
  const slug = layer.parent ?? layer.row.id
  if (!slug || saving.value) return
  const title = titleOf(slug)
  const result = await replaceMembers([...held(), slug], slug)
  if (result) {
    // An add is reversible by removing it again, which is one click away in
    // the row it just made — so no Undo is offered for one.
    forgetUndo()
    feedback.value = `Added ${title}${layerClause(reportedLayers(result, 'adoptedLayers'), 'on')}`
  }
  adding.value = false
}

/** DP-A2: the ask. Nothing has happened yet. */
function askRemove(slug: string): void {
  changeError.value = ''
  removing.value = slug
}

async function removeOne(slug: string, title: string): Promise<void> {
  const before = held()
  const result = await replaceMembers(before.filter(s => s !== slug), slug)
  removing.value = ''
  if (!result) return
  feedback.value = `Removed ${title}${layerClause(reportedLayers(result, 'removedLayers'), 'off')}`
  // The whole previous membership, in its previous order — so an Undo is a
  // restore and not a re-add, which would append (DP-A1's reorder note).
  clearTimeout(undoTimer)
  undoable.value = { datasets: before, title }
  undoTimer = setTimeout(() => {
    undoable.value = null
  }, UNDO_MS)
}

async function undo(): Promise<void> {
  const pending = undoable.value
  if (!pending) return
  forgetUndo()
  const result = await replaceMembers(pending.datasets, UNDO_BUSY)
  if (result) {
    feedback.value = `${pending.title} is back${layerClause(reportedLayers(result, 'adoptedLayers'), 'on')}`
  }
}

/** DP-A1: one step up or down, by sending the reordered membership. The
 *  server owns where an anchor sits, so what comes back may differ — which
 *  is why this re-reads rather than reordering the local copy. */
async function move(index: number, by: -1 | 1): Promise<void> {
  const order = held()
  const to = index + by
  if (to < 0 || to >= order.length) return
  const slug = order[index]
  ;[order[index], order[to]] = [order[to], order[index]]
  forgetUndo()
  const result = await replaceMembers(order, slug)
  if (result) feedback.value = `Moved ${titleOf(slug)} ${by < 0 ? 'up' : 'down'}`
}

/** Only a slug this set actually holds. A hand-edited `&open=` naming
 *  something else opens the list, not someone else's table. */
const open = computed(() => {
  const raw = route.query[SET_OPEN_KEY]
  const slug = Array.isArray(raw) ? raw[0] : raw
  if (typeof slug !== 'string' || !slug) return ''
  return props.members.some(m => m.slug === slug && m.kind === 'dataset') ? slug : ''
})

const openTitle = computed(() => props.members.find(m => m.slug === open.value)?.title ?? open.value)

function openOne(slug: string): void {
  void router.push({ query: { ...route.query, [SET_OPEN_KEY]: slug } })
}

function close(): void {
  const query = { ...route.query } as Record<string, unknown>
  delete query[SET_OPEN_KEY]
  void router.push({ query: query as Record<string, string> })
}
</script>

<style scoped>
.set-datasets {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  min-width: 0;
}

.state-note {
  margin: 0;
  font-size: var(--blo-text-body);
  color: var(--blo-stone);
}

.open-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  flex-wrap: wrap;
}

.open-name {
  font-size: var(--blo-text-body);
  font-weight: 600;
  color: var(--blo-ink);
}

.d-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 8px;
}

.d-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--blo-cream-divider);
}

.d-row:last-child {
  border-bottom: none;
}

.d-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.d-name {
  font-size: var(--blo-text-body);
  color: var(--blo-ink);
  overflow-wrap: anywhere;
}

.d-meta {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.d-missing .d-name {
  color: var(--blo-stone);
}

.d-acts {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}

/* The two reorder controls are a pair of glyphs, not words: they repeat on
   every row, and a row already carries three other controls. */
.d-move {
  padding: 2px 6px;
  line-height: 1.1;
}

/* DP-A2: the question reads as a question. It wraps rather than truncating —
   the clause about what SURVIVES a remove is the half a reader needs most,
   and it is at the end. */
.d-ask {
  font-size: var(--blo-text-meta);
  overflow-wrap: anywhere;
}

/* DP-A1: said where the row was, in the body's own colour. Not orange: this
   is a change that went through, not a caveat about one that did not. */
.d-feedback {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0;
  font-size: var(--blo-text-meta);
  color: var(--blo-ink-soft, #5c564e);
}

.add-row {
  margin: 0;
}

/* DP-C3: the panel is a column now, because what it holds is a browser and
   not a `<select>` and a button on one line. */
.add-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  min-width: 0;
}

.state-note.error {
  color: var(--blo-orange-deep);
}

@media (max-width: 640px) {
  .d-row {
    flex-wrap: wrap;
  }
}
</style>

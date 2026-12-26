<script setup lang="ts">
/**
 * A write the assistant wants to make (P6-7b, docs/CHAT.md §5).
 *
 * Nothing has happened. The model called a write tool and the server turned
 * the call into this card instead of running it, so the card asks the
 * question plainly: what it would do, the arguments that matter, and two
 * buttons. The first is named after what it does ("Save the note") and
 * confirms the STORED proposal — the arguments shown are the arguments that
 * execute. **Not now** only quietens the card: a proposal nobody confirms
 * stays proposed forever, harmless, so the button stays too.
 */
import { ref, computed } from 'vue'
import { RouterLink } from 'vue-router'
import { toAppPath, type ChatToolCall } from '@/lib/libraryChat'
import type { ActionState } from '@/composables/useLibraryChat'

const props = defineProps<{ call: ChatToolCall; state: ActionState }>()
const emit = defineEmits<{ (e: 'run', actionId: string): void }>()

/** "Not now" is a client-side act — it leaves the proposal as it was. */
const dismissed = ref(false)

/** What pressing the button does, in the words of the thing it changes. */
const ACTS: Record<string, string> = {
  create_note: 'Save the note',
  append_to_page: 'Add to the page',
  update_page: 'Replace the page',
  drop_link: 'Add the link',
  save_view: 'Save the view',
  create_working_set: 'Make the set',
  add_working_set_datasets: 'Add to the set',
  remove_working_set_datasets: 'Remove from the set',
  set_working_set_datasets: 'Replace the datasets',
  publish_working_set: 'Publish to the library',
  build_index: 'Save the index',
  measure_proximity: 'Measure the distances',
  rename_column: 'Rename it',
  remove_column: 'Remove it',
}

const actLabel = computed(() => {
  // With `create` it makes a page that is not there, and may still replace one.
  if (props.call.tool === 'update_page' && props.call.args?.create === true) return 'Save the page'
  return ACTS[props.call.tool] ?? 'Yes, do it'
})

/** The arguments worth reading, in the order a person would check them.
 *  Everything is shown; the named ones just come first. */
const FIRST = ['title', 'slug', 'name', 'url', 'section', 'body', 'markdown', 'text']

/**
 * The tools whose proposal is a DIFF on a working set (DP-A8).
 *
 * The server writes their headline as the diff — "Add Drinking water quality
 * to Infrastructure access · keeps 6" — so the card's job here is not to
 * undo that below the line. It names the set and the count in words, and the
 * slugs underneath it read as a list rather than as `["a","b"]`.
 */
const SET_MEMBERSHIP_TOOLS = new Set([
  'add_working_set_datasets',
  'remove_working_set_datasets',
  'set_working_set_datasets',
  'publish_working_set',
])

const isSetMembership = computed(() => SET_MEMBERSHIP_TOOLS.has(props.call.tool))

/** "1 dataset", "6 datasets" — the walkthrough's card said "1 datasets". */
function plural(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`
}

/**
 * One argument as a line of text.
 *
 * A list of slugs on a set tool is joined with commas and labelled with its
 * own count, because the thing a reader checks is *which ones* — and JSON
 * punctuation is the part of `["drinking-water-2022"]` that makes that hard.
 * Everything else is still shown exactly as it was.
 */
function render(key: string, value: unknown): { key: string; value: string } {
  if (isSetMembership.value && key === 'datasets' && Array.isArray(value)) {
    const slugs = value.map(v => String(v))
    return { key: `${key} (${plural(slugs.length, 'dataset')})`, value: slugs.join(', ') }
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return { key, value: text.length > 600 ? `${text.slice(0, 600)}…` : text }
}

const args = computed(() => {
  const entries = Object.entries(props.call.args ?? {})
    // The set is already named in the headline, in its own words rather than
    // as a slug, so repeating the slug under it buys the reader nothing.
    .filter(([key]) => !(isSetMembership.value && key === 'workingSet'))
  entries.sort(([a], [b]) => {
    const ia = FIRST.indexOf(a)
    const ib = FIRST.indexOf(b)
    return (ia < 0 ? FIRST.length : ia) - (ib < 0 ? FIRST.length : ib)
  })
  return entries.map(([key, value]) => render(key, value))
})

/**
 * What the set looks like now that it ran (DP-A8).
 *
 * The headline was written before the write happened, so it says what WOULD
 * change. Once it has, the result carries the real after-state, and "Done."
 * on its own leaves the reader to go and look. One line, from the numbers the
 * tool reported rather than from anything recomputed here.
 */
const doneLine = computed(() => {
  if (props.state !== 'done' || !isSetMembership.value) return null
  const result = props.call.result
  if (!result) return null
  if (props.call.tool === 'publish_working_set') {
    return typeof result.name === 'string' ? `${result.name} is in the library.` : null
  }
  const now = typeof result.now === 'number' ? result.now : null
  if (now === null) return null
  const added = Array.isArray(result.added) ? result.added.length : 0
  const removed = Array.isArray(result.removed) ? result.removed.length : 0
  const adopted = Array.isArray(result.adoptedLayers) ? result.adoptedLayers.length : 0
  const shed = Array.isArray(result.removedLayers) ? result.removedLayers.length : 0
  const parts: string[] = []
  if (added) parts.push(`added ${added}`)
  if (removed) parts.push(`removed ${removed}`)
  parts.push(`now ${plural(now, 'dataset')}`)
  if (adopted) parts.push(`${plural(adopted, 'layer')} drawn`)
  if (shed) parts.push(`${plural(shed, 'layer')} off the map`)
  return `${parts.join(' · ')}.`
})

/** Where the finished write landed, when it said. */
const openHref = computed(() => {
  const href = props.call.result?.href
  return typeof href === 'string' ? toAppPath(href) : null
})
</script>

<template>
  <section class="proposal" :class="state" data-testid="chat-proposal">
    <p class="proposal-head">
      <span class="proposal-label">The assistant wants to:</span>
      <span class="proposal-summary" data-testid="chat-proposal-summary">{{ call.summary }}</span>
    </p>

    <dl v-if="args.length" class="proposal-args" data-testid="chat-proposal-args">
      <template v-for="arg in args" :key="arg.key">
        <dt>{{ arg.key }}</dt>
        <dd>{{ arg.value }}</dd>
      </template>
    </dl>

    <div v-if="state === 'done'" class="proposal-said" data-testid="chat-proposal-done">
      <span data-testid="chat-proposal-done-line">{{ doneLine ?? 'Done.' }}</span>
      <RouterLink v-if="openHref" :to="openHref" data-testid="chat-proposal-open">Open it</RouterLink>
    </div>
    <p v-else-if="state === 'failed'" class="proposal-said bad" data-testid="chat-proposal-failed">
      That did not work. Nothing was changed.
    </p>
    <div v-else class="proposal-buttons">
      <p v-if="dismissed" class="proposal-said proposal-later" data-testid="chat-proposal-dismissed">
        Not done. It stays here if you change your mind.
      </p>
      <!-- Put off, it is no longer the thing to do next, so it loses its fill. -->
      <button
        type="button"
        :class="dismissed ? 'proposal-dismiss' : 'proposal-run'"
        :disabled="state === 'running'"
        data-testid="chat-proposal-run"
        @click="emit('run', call.id)"
      >
        {{ state === 'running' ? 'Working…' : actLabel }}
      </button>
      <button
        v-if="!dismissed"
        type="button"
        class="proposal-dismiss"
        :disabled="state === 'running'"
        data-testid="chat-proposal-dismiss"
        @click="dismissed = true"
      >
        Not now
      </button>
    </div>
  </section>
</template>

<style scoped>
.proposal {
  margin: 10px 0;
  padding: 12px 14px;
  background: var(--blo-orange-soft, rgba(255, 107, 28, 0.1));
  border: 1px solid var(--blo-orange-ring, rgba(255, 107, 28, 0.35));
  border-radius: 10px;
}

.proposal.done {
  background: var(--blo-green-soft, rgba(55, 179, 74, 0.12));
  border-color: var(--blo-green-deep, #1f7a2e);
}

.proposal.failed {
  background: #fdecea;
  border-color: #f0b4ac;
}

.proposal-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  font-size: 14px;
  color: var(--blo-ink, #111);
}

.proposal-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}

.proposal-summary {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.proposal-args {
  display: grid;
  grid-template-columns: minmax(4rem, auto) 1fr;
  gap: 2px 10px;
  margin: 8px 0 0;
  font-size: 13px;
}

.proposal-args dt {
  color: var(--blo-stone, #6b6560);
}

.proposal-args dd {
  margin: 0;
  min-width: 0;
  color: var(--blo-ink, #111);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.proposal-buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.proposal-run,
.proposal-dismiss {
  padding: 6px 16px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  border-radius: 999px;
  cursor: pointer;
}

.proposal-run {
  color: #fff;
  background: var(--blo-green-deep, #1f7a2e);
  border: 1px solid var(--blo-green-deep, #1f7a2e);
}

.proposal-dismiss {
  color: var(--blo-ink, #111);
  background: #fff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.proposal-run:disabled,
.proposal-dismiss:disabled {
  cursor: default;
  opacity: 0.6;
}

.proposal-said {
  margin: 10px 0 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--blo-stone, #6b6560);
}

.proposal-later {
  margin: 0;
}

.proposal-said a {
  margin-left: 6px;
  color: var(--blo-green-deep, #1f7a2e);
}

.proposal-said.bad {
  color: #7f1d1d;
}

@media (max-width: 640px) {
  .proposal-args,
  .proposal-said {
    font-size: 14px;
  }

  .proposal-run,
  .proposal-dismiss {
    flex: 1 1 0;
    min-height: 44px;
    font-size: 14px;
  }
}
</style>

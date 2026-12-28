<script setup lang="ts">
/**
 * One message in a conversation (P6-7b). Four roles, four shapes
 * (docs/CHAT.md §4):
 *
 *  - **user** — what the person typed, as they typed it.
 *  - **assistant** — what it did (collapsed tool lines), what it said
 *    (markdown), what it proposes (cards), where that came from (citations),
 *    and what to do with it.
 *  - **tool** — the result of a write the person confirmed: an outcome line,
 *    not prose.
 *  - **summary** — compaction. A quiet divider: everything before it is still
 *    in the thread, but the model reads this in its place.
 */
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { RouterLink } from 'vue-router'
import { renderMarkdown, referenceAttributes } from '@/lib/renderMarkdown'
import { kindLabel } from '@/lib/kb'
import { foldToolCalls } from '@/lib/libraryChat'
import { provenanceLine } from '@/lib/modelNames'
import ChatToolLine from './ChatToolLine.vue'
import ChatResultTable from './ChatResultTable.vue'
import ChatProposedAction from './ChatProposedAction.vue'
import ChatAnswerActions from './ChatAnswerActions.vue'
import { actionStateOf, type ChatMessageView } from '@/composables/useLibraryChat'

const props = defineProps<{
  message: ChatMessageView
  /** The question this answers — only an assistant message uses it. */
  question: string
  /** Ids of the proposals whose confirm is in flight. */
  runningActions: string[]
  /** P14-7: whether the host has a map pane a saved view can be drawn in. */
  canShowHere?: boolean
}>()

const emit = defineEmits<{
  (e: 'run', actionId: string): void
  /** P14-7: draw a saved view on the host's map rather than navigating. */
  (e: 'show-here', slug: string): void
}>()

const html = computed(() => (props.message.text ? renderMarkdown(props.message.text) : ''))

/** Reads happened; writes are waiting. The two are not the same kind of line,
 *  so they are not rendered in the same place. */
/** P14-1: a client call happened too — it ran in this browser — so it belongs
 *  with the reads. Filtering on `read` alone made it render nowhere, which is
 *  the worst of the three outcomes: the map moves and the transcript is
 *  silent about why. */
const reads = computed(() =>
  foldToolCalls(props.message.toolCalls.filter(call => call.kind === 'read' || call.kind === 'client')),
)
const writes = computed(() => props.message.toolCalls.filter(call => call.kind === 'write'))

const citations = computed(() => props.message.citations ?? [])
/** Did the answer actually use any of them? A web citation is only ever
 *  recorded when the answer cited the page the assistant opened, so "a tool
 *  opened a page that was then cited" lands here too. */
const anyCited = computed(() => citations.value.some(source => source.cited))
/** An answer the assistant worked for: it read, drew or proposed something.
 *  Writes count — "try it" is answered by proposing the thing, and the
 *  proposal is where that answer came from. */
const builtFromTools = computed(() => props.message.toolCalls.length > 0)
/**
 * CH-4: the block appears when the answer cited something, and otherwise only
 * under an answer that had no tools to work from.
 *
 * The uncited list is Ask's "Related material" — the top few excerpts offered
 * as leads when an answer cited none, which is a kindness under "the library
 * does not cover that". Under an answer built from tool results it is the
 * opposite: retrieval on "try it" returned landowner-engagement PDFs, and
 * printing them under a working set the assistant had just proposed said
 * those pages were behind it. Tool-built answer with nothing cited shows
 * nothing.
 */
const showCitations = computed(() => citations.value.length > 0 && (anyCited.value || !builtFromTools.value))
/** Ask's wording (P5-65): leads offered when nothing was cited are "related". */
const citationsHeading = computed(() => (anyCited.value ? 'Where this came from' : 'Related material'))

/** An answer worth keeping: it finished, and it said something. */
const keepable = computed(() => !props.message.pending && !!props.message.text.trim())

/** A confirmed write's message reads as one line; the JSON behind it is for
 *  the model, not the reader. */
const outcomeLine = computed(() => props.message.text.split('\n')[0])
const outcomeFailed = computed(() => props.message.toolCalls.some(call => call.status === 'failed'))

/**
 * Who answered (P16-6, P16-13): one quiet line under a finished answer,
 * reading the same `served` a loaded thread's message carries and a live
 * turn's `done` event set. Withheld while the turn is still pending — a
 * fallback mid-turn is not yet the turn's own story to tell.
 */
const provenance = computed(() => {
  if (props.message.pending || !props.message.served) return ''
  return provenanceLine(props.message.served)
})

/**
 * The silent wait gets a second word at twenty seconds (P16-13): a tool
 * call already says "running" with its own elapsed time, but a round with
 * no tool call at all — the model is simply thinking — had nothing. Watched
 * rather than computed from a fixed start, because the SAME message object
 * is reused across the pending window; there is no re-mount to re-run a
 * computed's one-time clock against.
 */
const pendingSilently = computed(() => !!props.message.pending && !props.message.text)
const stillWorking = ref(false)
let pendingTimer: ReturnType<typeof setTimeout> | null = null

function clearPendingTimer(): void {
  if (pendingTimer === null) return
  clearTimeout(pendingTimer)
  pendingTimer = null
}

watch(
  pendingSilently,
  silent => {
    clearPendingTimer()
    stillWorking.value = false
    if (silent) pendingTimer = setTimeout(() => (stillWorking.value = true), 20_000)
  },
  { immediate: true },
)

onBeforeUnmount(clearPendingTimer)

const thinkingText = computed(() => (stillWorking.value ? 'Still working…' : 'Reading the library…'))
</script>

<template>
  <article class="message" :class="message.role" :data-role="message.role" data-testid="chat-message">
    <!-- What the person asked -->
    <p v-if="message.role === 'user'" class="user-text" data-testid="chat-user-text">{{ message.text }}</p>

    <!-- Compaction (docs/CHAT.md §4): a divider, not a turn -->
    <template v-else-if="message.role === 'summary'">
      <p class="summary-label">Earlier in this conversation</p>
      <p class="summary-text" data-testid="chat-summary-text">{{ message.text }}</p>
    </template>

    <!-- The result of a write that was confirmed -->
    <p v-else-if="message.role === 'tool'" class="outcome" :class="{ bad: outcomeFailed }" data-testid="chat-outcome">
      {{ outcomeLine }}
    </p>

    <!-- An answer -->
    <template v-else>
      <template v-for="{ call, times } in reads" :key="call.id">
        <ChatToolLine :call="call" :times="times" />
        <!-- P14-5: the rows behind the line, for the two tools whose value
             IS the rows. The server decides which carry one. -->
        <ChatResultTable v-if="call.result" :result="call.result" />
      </template>

      <p v-if="message.pending && !message.text" class="thinking" data-testid="chat-thinking">{{ thinkingText }}</p>
      <!-- eslint-disable-next-line vue/no-v-html -- sanitized by renderMarkdown -->
      <div v-else class="answer" data-testid="chat-answer" v-html="html"></div>
      <p v-if="message.stopped" class="stopped" data-testid="chat-stopped">Stopped.</p>

      <ChatProposedAction
        v-for="call in writes"
        :key="call.id"
        :call="call"
        :state="actionStateOf(call, runningActions)"
        @run="$emit('run', $event)"
      />

      <section v-if="showCitations" class="citations" data-testid="chat-citations">
        <h3 class="citations-title">{{ citationsHeading }}</h3>
        <ol class="citation-list">
          <li v-for="source in citations" :key="source.n" class="citation" data-testid="chat-citation">
            <span class="citation-n">[{{ source.n }}]</span>
            <span class="citation-body">
              <!-- P16-9: a page fetched from the open web. The only citation
                   whose link leaves the app, so it is an anchor and not a
                   route — vue-router has nothing to resolve off-site. -->
              <a
                v-if="source.kind === 'web'"
                :href="source.url || source.href"
                target="_blank"
                rel="noopener"
                class="citation-title"
              >{{ source.title }}</a>
              <!-- P16-26: a citation is a reference like any other — the same
                   mark and the same path on hover a link in the answer above
                   it carries. The citation knows its own kind, which a path
                   like /library/<slug> cannot say, so it passes it. -->
              <RouterLink
                v-else
                :to="source.href"
                v-bind="referenceAttributes(source.href, source.kind)"
                class="citation-title"
              >{{ source.title }}</RouterLink>
              <span class="citation-kind">{{ kindLabel(source.kind) }}</span>
              <span class="citation-snippet">{{ source.snippet }}</span>
            </span>
          </li>
        </ol>
      </section>

      <ChatAnswerActions
        v-if="keepable"
        :question="question"
        :message="message"
        :can-show-here="canShowHere"
        @show-here="emit('show-here', $event)"
      />

      <!-- P16-13: who answered, once the turn is no longer in flight. -->
      <p v-if="provenance" class="provenance" data-testid="chat-provenance">{{ provenance }}</p>
    </template>
  </article>
</template>

<style scoped>
.message {
  min-width: 0;
  margin: 0 0 18px;
}

/* What the person said reads as a said thing: a tinted block, indented. */
.message.user {
  display: flex;
  justify-content: flex-end;
}

.user-text {
  max-width: 85%;
  margin: 0;
  padding: 8px 14px;
  font-size: 15px;
  line-height: 1.5;
  color: var(--blo-ink, #111);
  background: var(--blo-cream-deep, #ede8dd);
  border-radius: 14px 14px 2px 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.answer {
  font-size: 15px;
  line-height: 1.6;
  color: var(--blo-ink, #111);
  overflow-wrap: anywhere;
}

.answer :deep(p) {
  margin: 0 0 10px;
}

.answer :deep(p:last-child) {
  margin-bottom: 0;
}

.answer :deep(li) {
  margin-bottom: 4px;
}

/* P14-4. `display: block` is what makes a table scroll on its own: the answer
   column must never scroll sideways, and there is no wrapper to hang
   `overflow` on because the markup comes from `v-html`. */
.answer :deep(table) {
  display: block;
  overflow-x: auto;
  width: max-content;
  max-width: 100%;
  margin: 10px 0;
  border-collapse: collapse;
  font-size: var(--blo-text-meta, 13px);
  line-height: 1.45;
}

.answer :deep(th),
.answer :deep(td) {
  padding: 6px 10px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--blo-cream-divider, #e2ddd2);
  white-space: nowrap;
}

.answer :deep(th) {
  font-size: var(--blo-text-caption, 12px);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
}

.answer :deep(tbody tr:last-child td) {
  border-bottom: none;
}

/* Numbers line up, which is most of why a table was wanted. */
.answer :deep(td) {
  font-variant-numeric: tabular-nums;
}

.thinking,
.stopped {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--blo-stone, #6b6560);
}

.outcome {
  margin: 0;
  padding: 7px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  background: var(--blo-green-soft, rgba(55, 179, 74, 0.12));
  border-radius: 8px;
  overflow-wrap: anywhere;
}

.outcome.bad {
  color: #7f1d1d;
  background: #fdecea;
}

.summary-label {
  margin: 0 0 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--blo-stone-soft, #9a948e);
}

.summary-text {
  margin: 0;
  padding-left: 12px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--blo-stone, #6b6560);
  border-left: 2px solid var(--blo-cream-divider, #e0d9ca);
}

/* P16-13: the same quiet type role the "Earlier in this conversation"
 * divider's own label uses (`.summary-label`) — a caption, not prose, so who
 * answered reads as a small fact underneath the answer rather than a second
 * thing competing with it. */
.provenance {
  margin: 10px 0 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--blo-stone-soft, #9a948e);
}

.citations {
  margin-top: 14px;
}

.citations-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--blo-stone-soft, #9a948e);
}

.citation-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.citation {
  display: flex;
  gap: 8px;
  padding: 7px 0;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.citation-n {
  flex: 0 0 auto;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--blo-stone-soft, #9a948e);
}

.citation-body {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.citation-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: none;
}

.citation-title:hover {
  text-decoration: underline;
}

.citation-kind {
  padding: 1px 7px;
  font-size: 11px;
  color: var(--blo-stone, #6b6560);
  background: var(--blo-cream, #f7f4ee);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
}

.citation-snippet {
  flex-basis: 100%;
  font-size: 13px;
  line-height: 1.5;
  color: var(--blo-stone, #6b6560);
}

@media (max-width: 640px) {
  .user-text,
  .answer {
    font-size: 16px;
  }

  .user-text {
    max-width: 92%;
  }

  .summary-text,
  .outcome,
  .citation-n,
  .citation-snippet {
    font-size: 14px;
  }

  .citation-kind {
    font-size: 13px;
  }
}
</style>

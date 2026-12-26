<script setup lang="ts">
/**
 * Ask the knowledge base (P5-41). One box, one job: take a question and open
 * /ask with it. It appears on the landing, on dataset pages (with a `dataset`
 * hint so "ask about this data" knows which table), and as the follow-up box
 * on the answer page — so routing lives here rather than in each host.
 *
 * The hosting page never needs to know the URL shape: `askUrl` owns it.
 *
 * **MW-6 gave it a second mode, and the trigger is `view`.** A question asked
 * beside an open map pane is a question about what is on that pane — and
 * handing it to `/chat` threw exactly that away, because the conversation page
 * sends ITS pane, which is shut. So when a host passes the current view, the
 * question is answered here, with the view in the request, and the host page
 * and its map stay where they are. Without `view` nothing changes: the box
 * routes, as it has since P5-41.
 */
import { computed, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import {
  askUrl,
  askLibrary,
  askErrorMessage,
  rememberQuestion,
  QUESTION_MAX_CHARS,
  type AskAnswer,
} from '@/lib/ask'
import { renderMarkdown } from '@/lib/renderMarkdown'
import type { PaneContext } from '@/lib/libraryChat'

const props = withDefaults(
  defineProps<{
    placeholder?: string
    /** Pins an answer to one dataset (the explorer's "Ask about this data"). */
    dataset?: string
    /** Seed text — the answer page fills the follow-up box with nothing, the
     *  question it just asked appears above it instead. */
    modelValue?: string
    autofocus?: boolean
    label?: string
    /**
     * MW-6: what the host's map pane is showing right now
     * (`useCurrentView().view`), or null when there is no map on screen.
     * Set, this box answers in place with that context instead of routing.
     */
    view?: PaneContext | null
    /** MW-6: the same view as a short human line, for the placeholder. */
    contextSummary?: string
  }>(),
  { modelValue: '', view: null },
)

const emit = defineEmits<{
  (e: 'ask', question: string): void
  /** MW-6: the answer, for a host that wants to do something with it. */
  (e: 'answer', answer: AskAnswer): void
}>()

const router = useRouter()
const question = ref(props.modelValue)
watch(
  () => props.modelValue,
  value => {
    question.value = value ?? ''
  },
)

/** MW-6. The summary wins over a host's own placeholder: the host wrote
 *  "Ask about this data…" for a page, and this is the same invitation with
 *  the map added to it. */
const inputPlaceholder = computed(() => {
  const summary = props.contextSummary?.trim()
  if (summary) return `Ask about this data, or ${summary}`
  return props.placeholder ?? 'Ask a question about the library…'
})

const asking = ref(false)
const answer = ref<AskAnswer | null>(null)
const askError = ref('')

async function submit(): Promise<void> {
  const q = question.value.trim()
  if (!q || asking.value) return
  emit('ask', q)
  // What the page editor's "Insert citation" offers to quote.
  rememberQuestion(q, props.dataset)
  question.value = ''

  if (!props.view) {
    void router.push(askUrl(q, props.dataset))
    return
  }

  asking.value = true
  answer.value = null
  askError.value = ''
  try {
    const result = await askLibrary(q, props.dataset, props.view)
    answer.value = result
    emit('answer', result)
  } catch (err: unknown) {
    // The member wording: this box is on pages an admin and a member both
    // read, and `isAdmin` is not something a presentational box should know.
    askError.value = askErrorMessage(err)
  } finally {
    asking.value = false
  }
}
</script>

<template>
  <form class="ask-box" data-testid="ask-box" @submit.prevent="submit">
    <input
      v-model="question"
      type="text"
      class="ask-input"
      :maxlength="QUESTION_MAX_CHARS"
      :placeholder="inputPlaceholder"
      :aria-label="label ?? 'Ask about the library'"
      :autofocus="autofocus"
      autocomplete="off"
      data-testid="ask-input"
    />
    <button
      type="submit"
      class="blo-act blo-act--lg ask-submit"
      :disabled="!question.trim() || asking"
      data-testid="ask-submit"
    >{{ view ? 'Ask' : 'Ask in Chat →' }}</button>

    <!-- MW-6's second mode only. Inside the form, full width, so a host's own
         layout around the box is untouched by a mode it may never use. -->
    <p v-if="asking" class="ask-wait" data-testid="ask-waiting">Asking…</p>
    <p v-else-if="askError" class="ask-failed" data-testid="ask-error">{{ askError }}</p>
    <div v-else-if="answer" class="ask-answer" data-testid="ask-answer">
      <!-- `renderMarkdown` sanitises; the answer is the model's prose. -->
      <div class="ask-answer-body" v-html="renderMarkdown(answer.answer)"></div>
      <ol v-if="answer.sources.length" class="ask-answer-sources" data-testid="ask-answer-sources">
        <li v-for="source in answer.sources" :key="source.n">
          <RouterLink :to="source.href">{{ source.title }}</RouterLink>
        </li>
      </ol>
    </div>
  </form>
</template>

<style scoped>
.ask-box {
  display: flex;
  /* The input shrinks (`min-width: 0`) rather than wrapping, so this only ever
     puts MW-6's answer block on a line of its own. */
  flex-wrap: wrap;
  gap: 8px;
}

/* MW-6's in-place answer. Full-width children of the flex row above. */
.ask-wait,
.ask-failed,
.ask-answer {
  flex: 0 0 100%;
  margin: 0;
  font-size: 14px;
}

.ask-wait {
  color: var(--blo-stone, #6b7280);
}

.ask-failed {
  color: var(--blo-rust, #a33);
}

.ask-answer-sources {
  margin: 8px 0 0;
  padding-left: 20px;
  color: var(--blo-stone, #6b7280);
}

.ask-input {
  flex: 1;
  min-width: 0;
  padding: 10px 14px;
  font: inherit;
  font-size: 15px;
  color: var(--blo-ink, #111);
  background: #fff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
}

.ask-input:focus {
  outline: 2px solid var(--blo-green-deep, #1f7a2e);
  outline-offset: -1px;
}

/* P9-17: the look is `.blo-act--write` — the same green it already used, now
   at the one size a page-level write takes. It was `font: inherit`, so it
   rendered at a different size on each of the four pages that host this box.
   The padding stays, because it is what keeps the button the same height as
   the input beside it. */
.ask-submit {
  flex: 0 0 auto;
  padding: 10px 20px;
}

/* P5-60: the box people type a whole question into needs a real height, and
   16 px is the size below which iOS Safari zooms the page on focus. */
@media (max-width: 640px) {
  .ask-input {
    min-height: 44px;
    font-size: 16px;
  }

  .ask-submit {
    min-height: 44px;
    padding: 0 16px;
  }
}
</style>

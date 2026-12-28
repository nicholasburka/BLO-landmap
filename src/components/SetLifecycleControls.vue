<script setup lang="ts">
/**
 * What can be DONE to a working set, in one component (DP-B2).
 *
 * Mounted twice, in two shapes:
 *
 *  - **Full**, in the set page's header: the status pill with its owner and
 *    last edit, then Publish · Archive · Restore · Delete draft · Copy link ·
 *    Work in this set, and Unpublish last.
 *  - **Compact** (`compact`), as the Actions cell of a Your work row: the same
 *    verbs minus the two that only make sense where you already are (Copy link
 *    wants a page to share, Work-in-this-set wants a set you are looking at),
 *    plus Open and Make my own copy, which only make sense where you are NOT.
 *    Nothing in a row is filled until it is a question being answered.
 *
 * One component rather than two because every one of these controls carries a
 * sentence — a confirm, a refusal, an undo — and two copies of a sentence is
 * two sentences that will not stay the same. The words live here once; the
 * layout is the host's.
 *
 * **Which controls are drawn is a function of status and of who is asking**,
 * never of where the component is mounted:
 *
 *  - a draft publishes, shares and is deleted (by its owner alone);
 *  - a published set unpublishes and archives, and is NEVER deleted — the
 *    route answers 409 saying to archive it, so no row offers the press;
 *  - an archived set restores.
 *
 * A draft is not archivable either (`archiveWorkingSet` answers
 * `not-published`), which is why the draft row has no Archive: a control that
 * can only refuse is an advertisement, not a tool.
 *
 * **Nothing destructive happens on one click.** Unpublish and Archive ask once;
 * deleting a draft asks once and then stands an Undo for a day (DP-A2's rule, applied to
 * the set itself). The host is told what happened and reloads its own list;
 * this component never navigates, because Undo has to stay reachable.
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { useCurrentSet } from '@/composables/useCurrentSet'
import { friendlyError } from '@/lib/errors'
import {
  absoluteLink,
  archiveWorkingSet,
  deleteWorkingSetDraft,
  forkWorkingSet,
  holdsLine,
  mayDeleteDraft,
  mayManageSet,
  ownerLine,
  publishWorkingSet,
  restoreWorkingSet,
  setWorkspaceHref,
  shareTargetOf,
  statusLabel,
  statusOf,
  undeleteWorkingSetDraft,
  unpublishWorkingSet,
  type WorkingSetDetailRow,
  type WorkingSetRow,
} from '@/lib/workingSets'

const props = defineProps<{
  /** The set these controls act on. A list row or the detail — the detail is
   *  the only one that carries a draft's share link, so Share appears on the
   *  set's own page and not in a table. */
  set: WorkingSetRow | WorkingSetDetailRow
  /** Row mode: the verbs alone, no pill. */
  compact?: boolean
}>()

const emit = defineEmits<{
  /** The set's standing changed; the host should reload its list. */
  changed: [WorkingSetRow]
  /** A draft was deleted. The Undo line stays here, so the host must not
   *  navigate away — it reloads and keeps this row on screen. */
  deleted: [string]
  /** A fork was made: a draft of the caller's own. */
  forked: [{ slug: string; name: string }]
}>()

const { internalUser } = useAuth()

const status = computed(() => statusOf(props.set))
const mayManage = computed(() => mayManageSet(props.set, internalUser.value))
const mayDelete = computed(() => mayDeleteDraft(props.set, internalUser.value))

/** Which call is in flight, so every control disables together and the one
 *  being pressed can say what it is doing. */
const busy = ref('')
/** The quiet line: what just happened. A live region — the consequence is
 *  usually elsewhere on the page (a set leaving a list, a link on a clipboard). */
const note = ref('')
const error = ref('')
/** Which confirm is open: 'unpublish' | 'archive' | 'delete' | ''. Asked once,
 *  never twice. */
const asking = ref('')
/** Set after a delete, so the Undo stands where the controls were. */
const deleted = ref(false)

// --- Publish ---------------------------------------------------------------

const formOpen = ref(false)
const purpose = ref('')
const whatItAnswers = ref('')
/** The one refusal that is an answer: the set that already holds exactly
 *  these datasets and layers. */
const twin = ref<{ slug: string; title: string } | null>(null)

const canPublish = computed(() => !!purpose.value.trim() && !!whatItAnswers.value.trim())

/** What the twin says. Built from THIS set's members, which is sound because
 *  being a twin is holding exactly them — and from datasets and layers only,
 *  because that is what the server compared. An index is not part of
 *  the question. */
const twinLine = computed(() =>
  twin.value ? `“${twin.value.title}” already has exactly these: ${holdsLine(props.set)}.` : '',
)

function openForm(): void {
  formOpen.value = true
  purpose.value = props.set.purpose || ''
  whatItAnswers.value = props.set.whatItAnswers || ''
  twin.value = null
  error.value = ''
  note.value = ''
}

function closeForm(): void {
  formOpen.value = false
  twin.value = null
}

async function publish(force = false): Promise<void> {
  if (!canPublish.value || busy.value) return
  busy.value = 'publish'
  error.value = ''
  try {
    const outcome = await publishWorkingSet(props.set.slug, {
      purpose: purpose.value.trim(),
      whatItAnswers: whatItAnswers.value.trim(),
      ...(force ? { force: true } : {}),
    })
    if (outcome.twin) {
      twin.value = outcome.twin
      return
    }
    twin.value = null
    formOpen.value = false
    note.value = 'Published to the library.'
    emit('changed', outcome.published)
  } catch (err: unknown) {
    error.value = friendlyError(err, 'That set could not be published. Try again in a moment.')
  } finally {
    busy.value = ''
  }
}

// --- The rest of the lifecycle ---------------------------------------------

/** Every flip shares this: one call, one sentence, one reload. */
async function run(verb: string, call: () => Promise<WorkingSetRow>, said: string): Promise<void> {
  if (busy.value) return
  busy.value = verb
  error.value = ''
  note.value = ''
  try {
    emit('changed', await call())
    asking.value = ''
    note.value = said
  } catch (err: unknown) {
    error.value = friendlyError(err, 'That did not go through. Try again in a moment.')
  } finally {
    busy.value = ''
  }
}

const unpublish = () =>
  run(
    'unpublish',
    () => unpublishWorkingSet(props.set.slug),
    'Back to a private draft. Links you shared before no longer work; it has a new one.',
  )
const archive = () =>
  run('archive', () => archiveWorkingSet(props.set.slug), 'Archived. Links to it keep working.')
const restore = () => run('restore', () => restoreWorkingSet(props.set.slug), 'Restored to the library.')

async function undo(): Promise<void> {
  await run('undelete', () => undeleteWorkingSetDraft(props.set.slug), 'Brought back.')
  if (!error.value) deleted.value = false
}

async function remove(): Promise<void> {
  if (busy.value) return
  busy.value = 'delete'
  error.value = ''
  note.value = ''
  try {
    const gone = await deleteWorkingSetDraft(props.set.slug)
    deleted.value = true
    asking.value = ''
    emit('deleted', gone.slug)
  } catch (err: unknown) {
    error.value = friendlyError(err, 'That draft could not be deleted. Try again in a moment.')
  } finally {
    busy.value = ''
  }
}

async function fork(): Promise<void> {
  if (busy.value) return
  busy.value = 'fork'
  error.value = ''
  note.value = ''
  try {
    const made = await forkWorkingSet(props.set)
    note.value = `Copied as a private draft of your own: ${made.name}.`
    emit('forked', made)
  } catch (err: unknown) {
    error.value = friendlyError(err, 'That set could not be copied. Try again in a moment.')
  } finally {
    busy.value = ''
  }
}

// --- Share, and the current set -------------------------------------------

const share = computed(() => shareTargetOf(props.set))

async function copyShareLink(): Promise<void> {
  const target = share.value
  if (!target || busy.value) return
  const link = absoluteLink(target.path)
  busy.value = 'share'
  error.value = ''
  note.value = ''
  try {
    await navigator.clipboard.writeText(link)
    note.value = `Copied. ${target.note}`
  } catch {
    // Not an error the reader caused: no clipboard in this context. Hand over
    // the link itself so the action still completes by hand.
    note.value = `The browser would not take it. The link is ${link}`
  } finally {
    busy.value = ''
  }
}

const { currentSlug, choose } = useCurrentSet()
/** Somebody else's draft, or an archived set, takes nothing from this reader:
 *  working in one would send what they add nowhere. */
const mayWorkHere = computed(() => status.value === 'published' || (status.value === 'draft' && mayManage.value))
/** Said rather than offered again: pressing it would change nothing. */
const workingHere = computed(() => mayWorkHere.value && currentSlug.value === props.set.slug)

async function workHere(): Promise<void> {
  if (busy.value) return
  busy.value = 'current'
  error.value = ''
  note.value = ''
  try {
    // Through the shared state, not the route alone: the bar, the badge and
    // every "Mark" elsewhere follow it.
    if (!(await choose(props.set.slug))) note.value = 'Your current set could not be remembered. Try again in a moment.'
  } catch (err: unknown) {
    error.value = friendlyError(err, 'That is not your current set yet. Try again in a moment.')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="set-lifecycle" :class="{ compact }" data-testid="set-lifecycle">
    <!-- The standing: one pill, and who it belongs to. Not in a row, where
         the table's own Status and Edited columns say it. -->
    <p v-if="!compact" class="standing" data-testid="set-standing">
      <span class="pill" :class="`pill--${status}`" data-testid="set-status-pill">{{ statusLabel(set) }}</span>
      <span v-if="ownerLine(set)" class="standing-who" data-testid="set-owner-line">{{ ownerLine(set) }}</span>
      <!-- What else the page says about the set in one line: its counts. -->
      <slot name="standing" />
    </p>
    <!-- Its owner alone: to anybody else who can read this, it is not true. -->
    <p v-if="!compact && mayDelete && !deleted" class="blo-type-meta standing-private" data-testid="set-draft-private">
      Only you can see this set, unless you share its link.
    </p>

    <slot name="about" />

    <!-- The two lines publishing requires. A save asks for neither; this is
         the claim that the team should use it, and nobody can judge that
         without knowing what it is for and what it answers. -->
    <form v-if="formOpen" class="publish-form" data-testid="publish-form" @submit.prevent="publish(false)">
      <label class="publish-label" :for="`publish-purpose-${set.slug}`">Purpose</label>
      <input
        :id="`publish-purpose-${set.slug}`"
        v-model="purpose"
        type="text"
        maxlength="280"
        class="publish-input"
        data-testid="publish-purpose"
      />
      <label class="publish-label" :for="`publish-answers-${set.slug}`">What it answers</label>
      <input
        :id="`publish-answers-${set.slug}`"
        v-model="whatItAnswers"
        type="text"
        maxlength="280"
        class="publish-input"
        data-testid="publish-answers"
      />
      <span class="publish-acts">
        <button
          type="submit"
          class="blo-act blo-act--write"
          :disabled="!canPublish || !!busy"
          data-testid="publish-submit"
        >{{ busy === 'publish' ? 'Publishing…' : 'Publish' }}</button>
        <button type="button" class="blo-act" :disabled="!!busy" data-testid="publish-cancel" @click="closeForm">
          Cancel
        </button>
      </span>
      <span v-if="!canPublish" class="blo-type-unavailable publish-why" data-testid="publish-why">
        Both lines are needed before a set goes into the library.
      </span>

      <!-- The twin. Not an error: it is an answer with a link in it, and the
           two things a reader wants are that link and "publish anyway". -->
      <span v-if="twin" class="publish-twin" data-testid="publish-twin">
        <span data-testid="publish-twin-line">{{ twinLine }}</span>
        <RouterLink :to="setWorkspaceHref(twin.slug)" class="blo-act" data-testid="publish-twin-open">Open it</RouterLink>
        <button
          type="button"
          class="blo-act"
          :disabled="!!busy"
          data-testid="publish-force"
          @click="publish(true)"
        >Publish anyway</button>
      </span>
    </form>

    <p class="verbs blo-actions" data-testid="set-verbs">
      <!-- Open is a verb only where you are not already standing. -->
      <RouterLink
        v-if="compact"
        :to="setWorkspaceHref(set.slug)"
        class="blo-act"
        data-testid="set-open"
      >Open</RouterLink>

      <button
        v-if="status === 'draft' && mayManage && !formOpen"
        type="button"
        class="blo-act"
        :class="{ 'blo-act--write': !compact && !asking }"
        :disabled="!!busy"
        data-testid="set-publish"
        @click="openForm"
      >Publish to the library</button>

      <!-- A published set of somebody else's, as a draft of your own. In a row
           rather than on the page, because it is a thing you do to a set in a
           list of them. -->
      <button
        v-if="compact && status === 'published'"
        type="button"
        class="blo-act"
        :disabled="!!busy"
        data-testid="set-fork"
        @click="fork"
      >{{ busy === 'fork' ? 'Copying…' : 'Make my own copy' }}</button>

      <!-- Archive asks once. It is reversible and nothing is deleted, but it
           takes the set out of every list the team reads, which is a visible
           consequence on a single press. -->
      <template v-if="status === 'published' && mayManage">
        <template v-if="asking === 'archive'">
          <span class="blo-type-unavailable ask" data-testid="set-archive-ask">
            Archive “{{ set.name }}”? It leaves lists; links keep working. Restore any time.
          </span>
          <button
            type="button"
            class="blo-act blo-act--write"
            :disabled="!!busy"
            data-testid="set-archive-confirm"
            @click="archive"
          >{{ busy === 'archive' ? 'Archiving…' : 'Archive it' }}</button>
          <button type="button" class="blo-act" :disabled="!!busy" data-testid="set-archive-cancel" @click="asking = ''">
            Keep it
          </button>
        </template>
        <button
          v-else
          type="button"
          class="blo-act"
          :disabled="!!busy"
          data-testid="set-archive"
          @click="asking = 'archive'"
        >Archive</button>
      </template>

      <button
        v-if="status === 'archived' && mayManage"
        type="button"
        class="blo-act"
        :class="{ 'blo-act--write': !compact }"
        :disabled="!!busy"
        data-testid="set-restore"
        @click="restore"
      >{{ busy === 'restore' ? 'Restoring…' : 'Restore' }}</button>

      <!-- A published set is never deleted, so this is draft-only, and the
           owner's alone: an admin may unpublish or archive somebody's set and
           may not throw away their unfinished work. -->
      <template v-if="mayDelete && !deleted">
        <template v-if="asking === 'delete'">
          <span class="blo-type-unavailable ask" data-testid="set-delete-ask">
            Delete the draft “{{ set.name }}”? Nothing else is deleted, and you can undo this for a day.
          </span>
          <button
            type="button"
            class="blo-act blo-act--write"
            :disabled="!!busy"
            data-testid="set-delete-confirm"
            @click="remove"
          >{{ busy === 'delete' ? 'Deleting…' : 'Delete it' }}</button>
          <button type="button" class="blo-act" :disabled="!!busy" data-testid="set-delete-cancel" @click="asking = ''">
            Keep it
          </button>
        </template>
        <button
          v-else
          type="button"
          class="blo-act"
          :disabled="!!busy"
          data-testid="set-delete"
          @click="asking = 'delete'"
        >Delete draft</button>
      </template>

      <!-- DP-A2's rule applied to the set: the one destructive act on this
           object is a misclick somebody can take back. -->
      <span v-if="deleted" class="undo-line" role="status" data-testid="set-deleted">
        Deleted ·
        <button type="button" class="blo-act" :disabled="!!busy" data-testid="set-undo" @click="undo">
          {{ busy === 'undelete' ? 'Bringing it back…' : 'Undo' }}
        </button>
      </span>

      <template v-if="!compact">
        <button
          v-if="share"
          type="button"
          class="blo-act"
          :disabled="!!busy"
          data-testid="set-share"
          @click="copyShareLink"
        >Copy link</button>

        <span
          v-if="workingHere"
          class="working-here"
          role="status"
          title="Layers and counties you add anywhere in the library go to this set"
          data-testid="set-working-here"
        >Working in this set ✓</span>
        <button
          v-else-if="mayWorkHere"
          type="button"
          class="blo-act"
          title="Layers and counties you add anywhere in the library will go to this set"
          :disabled="!!busy"
          data-testid="set-work-here"
          @click="workHere"
        >{{ busy === 'current' ? 'Saving…' : 'Work in this set' }}</button>
        <!-- Said on the page as well as on hover: a phone has no hover. -->
        <span v-if="mayWorkHere" class="blo-type-meta work-why" data-testid="set-work-why">{{
          workingHere ? 'Anything you add goes into this set.' : 'Then anything you add goes into it.'
        }}</span>
      </template>

      <!-- Last, and it asks: it takes the set away from the whole team. -->
      <template v-if="status === 'published' && mayManage">
        <template v-if="asking === 'unpublish'">
          <span class="blo-type-unavailable ask" data-testid="set-unpublish-ask">
            Take “{{ set.name }}” back to a private draft? Your team will lose access and links you have shared will
            stop working. You can publish it again.
          </span>
          <button
            type="button"
            class="blo-act blo-act--write"
            :disabled="!!busy"
            data-testid="set-unpublish-confirm"
            @click="unpublish"
          >{{ busy === 'unpublish' ? 'Unpublishing…' : 'Unpublish it' }}</button>
          <button
            type="button"
            class="blo-act"
            :disabled="!!busy"
            data-testid="set-unpublish-cancel"
            @click="asking = ''"
          >Keep it</button>
        </template>
        <button
          v-else
          type="button"
          class="blo-act"
          :disabled="!!busy"
          data-testid="set-unpublish"
          @click="asking = 'unpublish'"
        >Unpublish</button>
      </template>
      <!-- The page's own links, at the end of the same row. -->
      <slot name="links" />
    </p>

    <p v-if="note" class="lifecycle-note" role="status" data-testid="set-lifecycle-note">{{ note }}</p>
    <p v-if="error" class="lifecycle-note error" role="alert" data-testid="set-lifecycle-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.set-lifecycle {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.standing {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0;
}

/* The pill says which of the three standings this is, and the colour is the
   only place the three differ — a draft is nobody else's business yet, an
   archived set is out of the lists, and published is the normal case, so
   published is the quiet one. */
.pill {
  padding: 1px 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  color: var(--blo-stone, #6b6560);
  background: #fff;
}

.pill--draft {
  color: #8a5a00;
  border-color: #e3c99a;
  background: #fdf5e6;
}

.pill--archived {
  color: var(--blo-stone, #6b6560);
  background: var(--blo-cream-deep, #efe9dc);
}

.pill--published {
  color: var(--blo-green-deep, #1f7a2e);
  border-color: var(--blo-green-deep, #1f7a2e);
}

.standing-who {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone, #6b6560);
}

.verbs {
  margin: 0;
  gap: 8px;
}

/* In the ink of a sentence: it is the part to read before the filled button
   after it. */
.ask {
  max-width: 64ch;
  font-size: 13px;
  color: var(--blo-ink, #111);
}

.working-here {
  font-size: 12px;
  font-weight: 600;
  color: var(--blo-stone, #6b6560);
}

.undo-line {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--blo-stone, #6b6560);
}

.publish-form {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 44rem;
  padding: 12px;
  background: #fff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
}

.publish-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--blo-ink, #111);
}

.publish-input {
  font: inherit;
  font-size: 13px;
  padding: 5px 8px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.publish-acts {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.publish-why {
  font-size: 12px;
}

.publish-twin {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 6px;
  font-size: 12px;
  color: var(--blo-ink, #111);
}

.lifecycle-note {
  margin: 0;
  font-size: 12px;
  color: var(--blo-stone, #6b6560);
  overflow-wrap: anywhere;
}

.lifecycle-note.error {
  color: #b71c1c;
}

/* In a table row the verbs wrap rather than widening the column. */
.compact .verbs {
  gap: 6px;
}

@media (max-width: 640px) {
  .publish-input {
    min-height: 44px;
    font-size: 16px;
  }

  .ask,
  .lifecycle-note,
  .standing-who {
    font-size: 14px;
  }
}
</style>

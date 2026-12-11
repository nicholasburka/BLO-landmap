<script setup lang="ts">
/**
 * Your work (DP-B3): the sets that are YOURS, newest edit first.
 *
 * A draft has no catalog row — that absence is its privacy (DP-B1) — so until
 * this existed there was no list anywhere that could show you one. Everything
 * made on this product now starts as a draft, which makes this the first
 * screen of the data plane rather than a convenience: it is where a person's
 * own work lives.
 *
 * **Five columns, because five things are being asked.** What it is (a link),
 * what standing it has, what it holds, when it last moved, and what can be
 * done to it. The verbs are `SetLifecycleControls` in compact mode — one
 * component owns every confirm and every refusal, here and on the set page.
 *
 * **No stale chips and no nudges** (Nick, 2026-12-11). A draft is kept exactly
 * as long as its owner keeps it; nothing here counts days, warns about age or
 * suggests tidying up. An unopened draft is somebody's work, not litter.
 *
 * **Archived sets are behind a toggle**, and fetched only when it is pressed:
 * the list route leaves them out by the catalog's own archived filter, so they
 * are a second request and a reader who is not looking for them pays nothing.
 */
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import SetLifecycleControls from '@/components/SetLifecycleControls.vue'
import { useAuth } from '@/composables/useAuth'
import { friendlyError } from '@/lib/errors'
import { relativeTime } from '@/lib/kb'
import {
  fetchWorkingSetRows,
  holdsWithIndexes,
  setWorkspaceHref,
  statusLabel,
  statusOf,
  type WorkingSetRow,
} from '@/lib/workingSets'

const emit = defineEmits<{
  /** Something's standing changed, so a host showing the team's published
   *  sets beside this has a stale list. */
  changed: []
}>()

const { internalUser } = useAuth()

const rows = ref<WorkingSetRow[]>([])
const archivedRows = ref<WorkingSetRow[]>([])
const loading = ref(true)
const error = ref('')
const showArchived = ref(false)
const archivedAsked = ref(false)

/** Mine: the sets this person owns. A draft in the list is already theirs —
 *  the route sends published sets plus the caller's own drafts — but a
 *  published set is anybody's, and this section is about one person's work. */
function mine(row: WorkingSetRow): boolean {
  const who = internalUser.value?.username
  return !!who && (row.owner || row.savedBy) === who
}

/** Newest edit first (Nick, 2026-12-11): `updatedAt` is what a dashboard
 *  sorts by. A set that has never been updated falls back to when it was
 *  saved rather than to the bottom. */
function movedAt(row: WorkingSetRow): number {
  const t = Date.parse(row.updatedAt || row.savedAt || '')
  return Number.isFinite(t) ? t : 0
}

const visible = computed<WorkingSetRow[]>(() => {
  const live = rows.value.filter(mine)
  const archived = showArchived.value ? archivedRows.value.filter(mine) : []
  return [...live, ...archived].sort((a, b) => movedAt(b) - movedAt(a))
})

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    rows.value = await fetchWorkingSetRows()
    if (archivedAsked.value) archivedRows.value = await fetchWorkingSetRows('archived')
  } catch (err: unknown) {
    error.value = friendlyError(err, 'Your work did not load. Try again in a moment.')
  } finally {
    loading.value = false
  }
}

onMounted(load)

async function toggleArchived(): Promise<void> {
  showArchived.value = !showArchived.value
  if (!showArchived.value || archivedAsked.value) return
  archivedAsked.value = true
  try {
    archivedRows.value = await fetchWorkingSetRows('archived')
  } catch (err: unknown) {
    error.value = friendlyError(err, 'The archived sets did not load. Try again in a moment.')
  }
}

/** Every verb lands here: reload both lists, and tell the host its own is
 *  stale. Reloading rather than patching the row in place — publishing moves
 *  a set between the two requests this reads. */
async function refresh(): Promise<void> {
  await load()
  emit('changed')
}

defineExpose({ refresh })
</script>

<template>
  <section class="your-work" data-testid="your-work">
    <div class="work-head">
      <h2 class="blo-type-section section-head">Your work</h2>
      <button
        type="button"
        class="blo-act"
        :aria-pressed="showArchived"
        data-testid="your-work-archived-toggle"
        @click="toggleArchived"
      >{{ showArchived ? 'Hide archived' : 'Show archived' }}</button>
    </div>

    <p v-if="loading" class="state-note" data-testid="your-work-loading">Looking for your sets…</p>
    <p v-else-if="error" class="state-note error" data-testid="your-work-error">{{ error }}</p>
    <p v-else-if="!visible.length" class="state-note" data-testid="your-work-empty">
      Nothing of your own yet. Draw some layers together with New working set, or fork a published set.
    </p>

    <div v-else class="work-table-wrap">
      <table class="work-table" data-testid="your-work-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Status</th>
            <th scope="col">Holds</th>
            <th scope="col">Edited</th>
            <th scope="col">Verbs</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in visible" :key="row.slug" data-testid="your-work-row" :data-set="row.slug">
            <td class="cell-name">
              <RouterLink :to="setWorkspaceHref(row.slug)" class="work-link" data-testid="your-work-name">{{
                row.name
              }}</RouterLink>
            </td>
            <td>
              <!-- The same pill as the set page's header. Its rules live in
                   both components: a scoped rule beats a shared class, and
                   `SetLifecycleControls` draws no pill in a row (the table
                   has a column for it). -->
              <span class="pill" :class="`pill--${statusOf(row)}`" data-testid="your-work-status">{{
                statusLabel(row)
              }}</span>
            </td>
            <td class="cell-holds" data-testid="your-work-holds">{{ holdsWithIndexes(row) }}</td>
            <td class="cell-edited" data-testid="your-work-edited">{{ relativeTime(row.updatedAt || row.savedAt) }}</td>
            <td class="cell-verbs">
              <SetLifecycleControls
                compact
                :set="row"
                @changed="refresh"
                @deleted="refresh"
                @forked="refresh"
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.your-work {
  min-width: 0;
}

.work-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.work-head h2 {
  margin: 0 0 10px;
}

/* The table scrolls inside its own box rather than widening the page. */
.work-table-wrap {
  overflow-x: auto;
  min-width: 0;
}

.work-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.work-table th {
  text-align: left;
  padding: 6px 10px 6px 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--blo-stone, #6b6560);
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
  white-space: nowrap;
}

.work-table td {
  padding: 8px 10px 8px 0;
  vertical-align: top;
  border-bottom: 1px solid var(--blo-cream-deep, #efe9dc);
}

.work-link {
  color: var(--blo-ink, #111);
  font-weight: 600;
  text-decoration: none;
}

.work-link:hover {
  color: var(--blo-green-deep, #1f7a2e);
}

.cell-holds,
.cell-edited {
  color: var(--blo-stone, #6b6560);
  white-space: nowrap;
}

.cell-name {
  min-width: 10rem;
}

/* Duplicated from SetLifecycleControls on purpose — see the comment in the
   markup above. */
.pill {
  display: inline-block;
  padding: 1px 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 999px;
  color: var(--blo-stone, #6b6560);
  background: #fff;
  white-space: nowrap;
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

.state-note {
  font-size: 14px;
  color: var(--blo-stone, #6b6560);
}

.state-note.error {
  color: #b71c1c;
}

@media (max-width: 640px) {
  .work-table {
    font-size: 14px;
  }

  .cell-name {
    min-width: 8rem;
  }

  .state-note {
    font-size: 14px;
  }
}
</style>

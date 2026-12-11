<script setup lang="ts">
/**
 * `/sets` — every working set, from the nav (DP-B6, nav half).
 *
 * `/sets/:slug` has been a set's own page since P11-2, and `/sets` was a 404:
 * the one object the whole data plane is built on had no index. Sets were
 * reachable only as a section partway down `/analysis`, which is a page about
 * TOOLS.
 *
 * Two sections, and the order is the point:
 *
 *  1. **Your work** — the same table as the hub's, component and all, because
 *     two tables of one thing is two tables that will disagree.
 *  2. **The library's sets** — what the team has published, with a status
 *     filter. Who owns each one and when it last moved, because that is what
 *     a person scanning somebody else's set wants to know first.
 *
 * **The filter can only ask for what the server may honestly answer.** A draft
 * has no catalog row and is nobody else's business, so `?status=draft` returns
 * the caller's OWN drafts and the filter says so out loud rather than
 * pretending it is showing the team's.
 */
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import YourWork from '@/components/YourWork.vue'
import { friendlyError } from '@/lib/errors'
import { relativeTime } from '@/lib/kb'
import {
  fetchWorkingSetRows,
  holdsWithIndexes,
  ownerLine,
  setWorkspaceHref,
  statusLabel,
  statusOf,
  type WorkingSetRow,
  type WorkingSetStatus,
} from '@/lib/workingSets'

/** What the filter may ask for. `''` is everything the caller may see — the
 *  published sets plus their own drafts, which is the list route's default. */
const FILTERS: { id: '' | WorkingSetStatus; label: string }[] = [
  { id: '', label: 'Everything you can see' },
  { id: 'published', label: 'Published' },
  { id: 'draft', label: 'Your drafts' },
  { id: 'archived', label: 'Archived' },
]

const filter = ref<'' | WorkingSetStatus>('published')
const rows = ref<WorkingSetRow[]>([])
const loading = ref(true)
const error = ref('')

/** Newest edit first, like Your work — `updatedAt` is what a list of sets is
 *  read by. */
function movedAt(row: WorkingSetRow): number {
  const t = Date.parse(row.updatedAt || row.savedAt || '')
  return Number.isFinite(t) ? t : 0
}

const listed = computed(() => [...rows.value].sort((a, b) => movedAt(b) - movedAt(a)))

/** The one case the filter has to be honest about. */
const draftsAreYours = computed(() => filter.value === 'draft')

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    rows.value = await fetchWorkingSetRows(filter.value || undefined)
  } catch (err: unknown) {
    rows.value = []
    error.value = friendlyError(err, 'The sets did not load. Try again in a moment.')
  } finally {
    loading.value = false
  }
}

watch(filter, load, { immediate: true })
</script>

<template>
  <div class="sets-view">
    <div class="sets-panel">
      <header class="sets-header">
        <h1>Sets</h1>
        <p class="blo-type-body blo-type-body--measure lede">
          A working set is what an analysis runs against: the datasets, the layers they draw, and the indexes written
          onto them. Everything you make starts as a draft only you can see.
        </p>
      </header>

      <!-- Yours first, drafts included — the hub's own component. -->
      <YourWork @changed="load" />

      <section class="library-sets" data-testid="library-sets">
        <div class="sets-head">
          <h2 class="blo-type-section section-head">The library's sets</h2>
          <label class="filter-label" for="sets-status">
            Show
            <select id="sets-status" v-model="filter" class="blo-select" data-testid="sets-status-filter">
              <option v-for="option in FILTERS" :key="option.id" :value="option.id">{{ option.label }}</option>
            </select>
          </label>
        </div>

        <p v-if="draftsAreYours" class="blo-type-meta filter-note" data-testid="sets-drafts-note">
          A draft is private, so the only drafts here are your own.
        </p>

        <p v-if="loading" class="state-note" data-testid="sets-loading">Looking for sets…</p>
        <p v-else-if="error" class="state-note error" data-testid="sets-error">{{ error }}</p>
        <p v-else-if="!listed.length" class="state-note" data-testid="sets-empty">
          Nothing here. Draw some layers together with New working set on Analysis, and publish it when it is worth the
          team's time.
        </p>

        <ul v-else class="sets-list" data-testid="sets-list">
          <li v-for="row in listed" :key="row.slug" class="sets-row" data-testid="sets-row" :data-set="row.slug">
            <RouterLink :to="setWorkspaceHref(row.slug)" class="sets-link" data-testid="sets-row-name">{{
              row.name
            }}</RouterLink>
            <span class="pill" :class="`pill--${statusOf(row)}`" data-testid="sets-row-status">{{
              statusLabel(row)
            }}</span>
            <span class="sets-holds" data-testid="sets-row-holds">{{ holdsWithIndexes(row) }}</span>
            <span v-if="ownerLine(row)" class="sets-who" data-testid="sets-row-who">{{ ownerLine(row) }}</span>
            <span class="sets-sr-only">{{ relativeTime(row.updatedAt || row.savedAt) }}</span>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.sets-view {
  flex-grow: 1;
  display: flex;
  justify-content: center;
  padding: 32px 20px 60px;
  background-color: var(--blo-cream);
}

.sets-panel {
  width: 100%;
  min-width: 0;
  max-width: 900px;
}

.sets-header h1 {
  margin: 0 0 4px;
  font-family: var(--blo-font-display);
  font-size: 1.7rem;
  font-weight: 500;
  color: var(--blo-ink);
}

.lede {
  margin: 0 0 20px;
}

.your-work {
  margin-bottom: 28px;
}

.sets-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.sets-head h2 {
  margin: 0 0 10px;
}

.filter-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--blo-stone);
}

.filter-note {
  margin: 0 0 8px;
}

.sets-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.sets-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 0;
  border-top: 1px solid var(--blo-cream-divider);
}

.sets-link {
  color: var(--blo-ink);
  font-weight: 600;
  text-decoration: none;
}

.sets-link:hover {
  color: var(--blo-green-deep);
}

.sets-holds,
.sets-who {
  font-size: 12px;
  color: var(--blo-stone);
}

/* The relative edit time is already in `ownerLine`; this is the same fact for
   a reader who cannot see that line's own ordering. */
.sets-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

/* The pill, as on the set page and in Your work. */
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
  color: var(--blo-stone);
}

.state-note.error {
  color: #b71c1c;
}

@media (max-width: 640px) {
  .sets-view {
    padding: 20px 12px 40px;
  }

  .sets-view,
  .sets-panel,
  .sets-header {
    min-width: 0;
    max-width: 100%;
  }

  .sets-header h1 {
    font-size: clamp(20px, 6.5vw, 1.7rem);
  }

  .sets-link,
  .lede {
    overflow-wrap: anywhere;
  }

  .sets-row {
    min-height: 44px;
  }

  .sets-holds,
  .sets-who,
  .filter-label,
  .state-note {
    font-size: 14px;
  }
}
</style>

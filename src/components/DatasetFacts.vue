<template>
  <div class="dataset-facts" data-testid="dataset-facts">
    <dl v-if="facts.length" class="facts">
      <div v-for="fact in facts" :key="fact.id" class="fact" :data-testid="`fact-${fact.id}`">
        <dt>{{ fact.label }}</dt>
        <dd>
          <a v-if="fact.href" :href="fact.href" target="_blank" rel="noopener noreferrer" :title="fact.href">{{ fact.value }}</a>
          <template v-else>{{ fact.value }}</template>
        </dd>
      </div>
    </dl>

    <section v-if="measures.length" class="measures" data-testid="dataset-measures">
      <h2 class="blo-type-section">{{ measures.length === 1 ? 'What it measures' : `What it measures · ${measures.length}` }}</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Measure</th>
            <th scope="col">Measured in</th>
            <th scope="col">Lowest to highest</th>
            <th scope="col">Direction</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="measure in shown" :key="measure.id" data-testid="dataset-measure">
            <th scope="row">
              <span class="measure-name">{{ measure.name }}</span>
              <span v-if="measure.description" class="measure-more">{{ measure.description }}</span>
              <span v-if="measure.note" class="measure-more" data-testid="dataset-measure-note">
                <strong>Blanks and zeros:</strong> {{ measure.note }}
              </span>
            </th>
            <td data-label="Measured in">{{ measure.unit }}</td>
            <td data-label="Lowest to highest">{{ measure.range || 'Not recorded' }}</td>
            <td data-label="Direction">{{ measure.direction }}</td>
          </tr>
        </tbody>
      </table>
      <button
        v-if="measures.length > PREVIEW"
        type="button"
        class="blo-act measures-more"
        :aria-expanded="all"
        data-testid="dataset-measures-all"
        @click="all = !all"
      >{{ all ? 'Show fewer' : `Show all ${measures.length} measures` }}</button>
    </section>
  </div>
</template>

<script setup lang="ts">
/** The facts and the measures at the top of a dataset's Overview. What they
 *  are is `@/lib/datasetFacts`'; this lays them out. */
import { computed, ref, watch } from 'vue'
import { datasetFacts, datasetMeasures } from '@/lib/datasetFacts'
import { sharedManifest, type InternalLayerManifestEntry } from '@/lib/internalLayers'
import { layerIdForEntry, type CatalogEntry } from '@/lib/libraryCatalog'

const props = defineProps<{ entry: CatalogEntry }>()

/** Enough to see what kind of table it is; a few hold a hundred columns. */
const PREVIEW = 8
const all = ref(false)

const manifest = ref<InternalLayerManifestEntry[]>([])
watch(
  () => props.entry.slug,
  async () => {
    all.value = false
    if (!layerIdForEntry(props.entry)) return
    try {
      manifest.value = (await sharedManifest()) ?? []
    } catch {
      // The rest of the page still says what it can.
      manifest.value = []
    }
  },
  { immediate: true },
)

const facts = computed(() => datasetFacts(props.entry))
const measures = computed(() => datasetMeasures(props.entry, manifest.value))
const shown = computed(() => (all.value ? measures.value : measures.value.slice(0, PREVIEW)))
</script>

<style scoped>
.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
  gap: 12px 24px;
  margin: 16px 0 24px;
  padding: 14px 0;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.fact {
  min-width: 0;
}

.facts dt {
  font-size: var(--blo-text-caption);
  color: var(--blo-stone, #6b6560);
}

.facts dd {
  margin: 0;
  font-size: var(--blo-text-body);
  color: var(--blo-ink, #111);
  overflow-wrap: anywhere;
}

.facts a {
  color: var(--blo-green-deep, #1f7a2e);
}

.measures {
  margin: 0 0 24px;
}

.measures h2 {
  margin: 0 0 8px;
}

table {
  width: 100%;
  font-size: var(--blo-text-meta);
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-collapse: separate;
  border-spacing: 0;
  border-radius: 8px;
}

th,
td {
  padding: 8px 12px;
  text-align: left;
  vertical-align: top;
}

thead th {
  font-size: var(--blo-text-caption);
  font-weight: 600;
  color: var(--blo-stone, #6b6560);
  white-space: nowrap;
}

tbody th,
tbody td {
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}

tbody td {
  color: var(--blo-ink-soft, #2a2a2a);
}

.measure-name {
  font-weight: 600;
  color: var(--blo-ink, #111);
}

.measure-more {
  display: block;
  max-width: 60ch;
  margin-top: 2px;
  color: var(--blo-stone, #6b6560);
}

.measure-more strong {
  font-weight: 600;
}

.measures-more {
  margin-top: 8px;
}

/* A phone reads one measure at a time: name, then its three facts named. */
@media (max-width: 640px) {
  .facts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 16px;
  }

  thead {
    display: none;
  }

  tr,
  tbody th,
  tbody td {
    display: block;
  }

  tbody tr {
    padding: 10px 12px;
    border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
  }

  tbody tr:first-child {
    border-top: 0;
  }

  tbody th,
  tbody td {
    padding: 0;
    font-size: 14px;
    border-top: 0;
  }

  tbody td {
    margin-top: 2px;
  }

  tbody td::before {
    content: attr(data-label) ': ';
    color: var(--blo-stone, #6b6560);
  }
}
</style>

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * Hold the county table as a dataset (DP-D1) — the form.
 *
 * What is judged here is that a reader knows what is about to be written to
 * the team's library before they press: the sentence names the size, the
 * filing and the blanks, and it follows the checkboxes rather than describing
 * the table it started from. The call itself is faked; everything the reader
 * sees is real.
 */
vi.mock('@/lib/workingSets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/workingSets')>()
  return { ...actual, holdSetAsDataset: vi.fn() }
})

import { holdSetAsDataset, type HeldDataset } from '@/lib/workingSets'
import HoldAsDatasetForm, { type HoldColumnChoice } from '../HoldAsDatasetForm.vue'

const mocked = vi.mocked(holdSetAsDataset)

/** Two county layers about water, a point layer's roll-up about
 *  infrastructure, and one index — the table the review's Move 3 describes. */
const COLUMNS: HoldColumnChoice[] = [
  { id: 'internal-wells', name: 'Well violations', kind: 'layer', isIndex: false, topic: 'water' },
  { id: 'internal-lead', name: 'Lead exceedances', kind: 'layer', isIndex: false, topic: 'water' },
  { id: 'internal-plants~count', name: 'Plants per county', kind: 'layer', isIndex: false, topic: 'infrastructure' },
  { id: 'water-stress', name: 'Water stress', kind: 'derived', isIndex: true, topic: null },
]

/** The counties each column covers, as the host's table counts them. */
const ROWS: Record<string, string[]> = {
  'internal-wells': ['47157', '28033', '13121'],
  'internal-lead': ['47157', '13121'],
  'internal-plants~count': ['47157'],
  'water-stress': ['47157', '13121'],
}

const HELD: HeldDataset = {
  dataset: 'water-pressure-by-county',
  href: '/library/water-pressure-by-county',
  rows: 3,
  columns: 4,
  title: 'Water pressure by county',
  category: 'water',
  layerId: 'internal-water-pressure-by-county',
  primary: 'water_stress',
}

let router: Router

async function mountForm(props: Record<string, unknown> = {}) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/library/:slug', component: { template: '<div />' } },
      { path: '/sets/:slug', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  return mount(HoldAsDatasetForm, {
    props: {
      setSlug: 'drinking-water-pressure',
      setName: 'Drinking water pressure',
      columns: COLUMNS,
      countRows: (ids: string[]) => new Set(ids.flatMap(id => ROWS[id] ?? [])).size,
      ...props,
    },
    global: { plugins: [router] },
  })
}

beforeEach(() => {
  mocked.mockReset()
})

describe('the hold form (DP-D1)', () => {
  it('opens on the set’s name, every column, and the index drawn', async () => {
    const w = await mountForm()
    expect((w.get('[data-testid="hold-name"]').element as HTMLInputElement).value).toBe('Drinking water pressure')
    // Every column ticked, and the INDEX first — it is the column somebody
    // built, and the one they are most likely to want drawn.
    expect(w.findAll('[data-testid^="hold-col-"]').map(c => c.get('.hold-col-name').text())).toEqual([
      'Water stress',
      'Well violations',
      'Lead exceedances',
      'Plants per county',
    ])
    for (const column of COLUMNS) {
      expect((w.get(`[data-testid="hold-pick-${column.id}"]`).element as HTMLInputElement).checked).toBe(true)
    }
    expect((w.get('[data-testid="hold-primary-water-stress"]').element as HTMLInputElement).checked).toBe(true)
  })

  it('says what will be written, and follows the checkboxes', async () => {
    const w = await mountForm()
    // Three counties between the four columns, filed under water (two of the
    // three LAYER columns are water; the index answers to no subject).
    expect(w.get('[data-testid="hold-summary"]').text()).toBe(
      'A new dataset in the library, 3 rows, 4 columns, filed under Water, with this set as its source. ' +
        'Blank stays blank.',
    )

    // Drop the two water layers and the filing changes with them.
    await w.get('[data-testid="hold-pick-internal-wells"]').setValue(false)
    await w.get('[data-testid="hold-pick-internal-lead"]').setValue(false)
    expect(w.get('[data-testid="hold-summary"]').text()).toContain('2 rows, 2 columns, filed under Infrastructure')
  })

  it('moves the drawn column when the one drawing it is dropped', async () => {
    const w = await mountForm()
    await w.get('[data-testid="hold-pick-water-stress"]').setValue(false)
    // The radio cannot point at a column that is not going into the file.
    expect((w.get('[data-testid="hold-primary-internal-wells"]').element as HTMLInputElement).checked).toBe(true)
    expect((w.get('[data-testid="hold-primary-water-stress"]').element as HTMLInputElement).disabled).toBe(true)
  })

  it('needs what-it-answers, a name, and at least one column — and says which', async () => {
    const w = await mountForm()
    expect((w.get('[data-testid="hold-submit"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(w.get('[data-testid="hold-why"]').text()).toContain('Say what it answers')

    await w.get('[data-testid="hold-answers"]').setValue('Which counties have the worst water')
    expect((w.get('[data-testid="hold-submit"]').element as HTMLButtonElement).disabled).toBe(false)

    await w.get('[data-testid="hold-name"]').setValue('   ')
    expect(w.get('[data-testid="hold-why"]').text()).toBe('Name it before holding it.')

    await w.get('[data-testid="hold-name"]').setValue('Water table')
    for (const column of COLUMNS) await w.get(`[data-testid="hold-pick-${column.id}"]`).setValue(false)
    expect(w.get('[data-testid="hold-why"]').text()).toBe('Choose at least one column.')
    expect((w.get('[data-testid="hold-submit"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('sends “all” for the whole table, and the ids for a subset', async () => {
    const w = await mountForm()
    mocked.mockResolvedValue(HELD)
    await w.get('[data-testid="hold-answers"]').setValue('Which counties have the worst water')
    await w.get('[data-testid="hold-fields"]').trigger('submit')
    await flushPromises()
    expect(mocked).toHaveBeenCalledWith('drinking-water-pressure', {
      name: 'Drinking water pressure',
      whatItAnswers: 'Which counties have the worst water',
      columns: 'all',
      primary: 'water-stress',
    })

    const subset = await mountForm()
    mocked.mockClear()
    await subset.get('[data-testid="hold-answers"]').setValue('One score per county')
    for (const id of ['internal-wells', 'internal-lead', 'internal-plants~count']) {
      await subset.get(`[data-testid="hold-pick-${id}"]`).setValue(false)
    }
    await subset.get('[data-testid="hold-fields"]').trigger('submit')
    await flushPromises()
    expect(mocked).toHaveBeenCalledWith('drinking-water-pressure', {
      name: 'Drinking water pressure',
      whatItAnswers: 'One score per county',
      columns: ['water-stress'],
      primary: 'water-stress',
    })
  })

  it('reports what was written, with the two places to go from it', async () => {
    const w = await mountForm()
    mocked.mockResolvedValue(HELD)
    await w.get('[data-testid="hold-answers"]').setValue('Which counties have the worst water')
    await w.get('[data-testid="hold-fields"]').trigger('submit')
    await flushPromises()

    // The SERVER's filing, not the form's prediction.
    const done = w.get('[data-testid="hold-done"]')
    expect(done.text()).toContain('Water pressure by county')
    expect(done.text()).toContain('3 rows, 4 columns, filed under Water')
    expect(w.get('[data-testid="hold-open"]').attributes('href')).toBe('/library/water-pressure-by-county?tab=data')
    // And the map link carries the way back to the set, like every other one.
    expect(w.get('[data-testid="hold-show-on-map"]').attributes('href')).toBe(
      '/?layers=internal-water-pressure-by-county&from=%2Fsets%2Fdrinking-water-pressure&fromTitle=Drinking+water+pressure',
    )
    // The form is gone: pressing it again would make a second dataset.
    expect(w.find('[data-testid="hold-fields"]').exists()).toBe(false)
    expect(w.emitted('held')?.[0]).toEqual([HELD])
  })

  it('shows the server’s own refusal and keeps the form open', async () => {
    const w = await mountForm()
    mocked.mockRejectedValue(new Error('“Wells” is already in the library at “wells”. Give this one a different name.'))
    await w.get('[data-testid="hold-answers"]').setValue('x')
    await w.get('[data-testid="hold-fields"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="hold-error"]').text()).toContain('already in the library at “wells”')
    expect(w.find('[data-testid="hold-fields"]').exists()).toBe(true)
    expect(w.emitted('held')).toBeUndefined()
  })
})
